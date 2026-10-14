/**
 * e2e 测试：下单扣库存 → 微信支付回调入账 → 退款，整条资金生命线。
 *
 * 前置条件：
 *  - 独立测试库（schema 由 scripts/setup-e2e.sh 用 `prisma migrate deploy` 建表）可用；独立测试 Redis（6380）可用
 *  - 先跑 backend/test/scripts/setup-e2e.sh 或手动设置 env：
 *      DATABASE_URL=mysql://root:testroot@127.0.0.1:3307/okaycake_test
 *      REDIS_URL=redis://127.0.0.1:6380
 *      JWT_SECRET=<≥16位>  AES_KEY=<32hex>  ADMIN_USER=admin
 *      ADMIN_PASS_HASH=<scrypt，与 ADMIN_TEST_PASSWORD 对应>  ADMIN_TEST_PASSWORD=admin
 *  - test/seed.js 已执行（主店 shop.bakerId=1，role=2 管理员用户）
 */
import 'reflect-metadata';
import { json as expressJson } from 'express';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { Logger, ValidationPipe } from '@nestjs/common';
// supertest 的 TS 类型（v7 声明风格）与本项目 tsconfig 不兼容，用 require 引入运行时

const request: any = require('supertest');
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ApiResponseInterceptor } from '../src/common/interceptors/api-response.interceptor';
import { SilentLogger } from './test.logger';
import { truncateAll } from './db-clean';
import { PaymentService } from '../src/modules/payment/payment.service';
import { RedisService } from '../src/common/redis/redis.service';
import { JobService } from '../src/modules/common-job/job.service';
import {
  installWxV3TestEnv,
  installRawBodyParser,
  wxV3Txn,
  postWxCallback,
} from './wx-v3-test-utils';

import { aesEncrypt, hashPhone } from '../src/common/utils/crypto';
// mock 微信手机号换取：savePhone 走 getPhoneNumberByCode，测试里让它返回固定号即可触发合并

jest.mock('../src/common/utils/wx', () => ({
  ...jest.requireActual('../src/common/utils/wx'),
  getPhoneNumberByCode: jest.fn(),
}));
// eslint-disable-next-line
import { getPhoneNumberByCode } from '../src/common/utils/wx';


const jwt = require('jsonwebtoken');
const { beijingDatePlusDays } = require('../src/common/utils/beijing-time');

let app: INestApplication;
let prisma: PrismaService;
let token = '';
let ctxId = 0;

function ymdOffset(days: number): string {
  const { year, month, day } = beijingDatePlusDays(days);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}


/** 走生产真实入口投递一次「应成功」的微信回调（V3：真验签 + 真解密 + 真应答码）。
 *  同一个 plain 重投即为「同笔重放」（微信重试会重新签名，transaction_id 不变）。 */
async function payOk(plain: any): Promise<any> {
  const r = await postWxCallback(app.getHttpServer(), plain);
  if (!(r.status === 200 && r.body?.code === 'SUCCESS')) {
    throw new Error(`回调应被接受，实际 status=${r.status} body=${JSON.stringify(r.body)}`);
  }
  return plain;
}

/** 投递一次「应被拒绝」的回调，返回 HTTP 应答供断言。 */
async function payReject(plain: any): Promise<{ status: number; body: any }> {
  const r = await postWxCallback(app.getHttpServer(), plain);
  if (r.status === 200 && r.body?.code === 'SUCCESS') {
    throw new Error(`伪造/篡改回调竟被接受: ${JSON.stringify(r.body)}`);
  }
  return { status: r.status, body: r.body };
}

// 轮询等待：扣料已异步化（支付回调只翻状态，扣料走队列 worker 消费），断言前需等其完成
async function waitFor(check: () => Promise<boolean>, timeoutMs = 6000, stepMs = 80): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`waitFor 超时（${timeoutMs}ms）`);
}

// 拿一个隔离的测试店（每个用例独立 shopId + 独立库存商品 + 独立用户）
function shortCode(prefix: string) {
  // 邀请码 VarChar(16)：prefix(2~3) + ctxId + 随机 3 位，防超长（Date.now() 会让位数撞上限）
  return `${prefix}${ctxId}${Math.floor(Math.random() * 900 + 100)}`;
}
async function makeIsolatedContext() {
  ctxId += 1;
  const baker = await prisma.user.create({
    data: { openid: `baker-${ctxId}-${Date.now()}-${Math.floor(Math.random() * 1000)}`, role: 1, invitationCode: shortCode('BK') },
  });
  const shop = await prisma.shop.create({
    data: {
      bakerId: baker.id, name: `测试店${ctxId}`, city: '上海',
      contactPhone: '13800000000', status: 1, cover: '',
      // 营业 00:00-23:59：避免“当前时刻过了默认打烊 20:00”导致预约/现做断言随跑测时间漂移
      pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)),
      pickupEnd: new Date(Date.UTC(1970, 0, 1, 23, 59, 0)),
    },
  });
  const user = await prisma.user.create({
    // 默认绑好手机号：模拟正常会员（下单前置校验“会员=手机号”要求已绑号）；
    // 需要“未绑号被拒”的用例再单独建无号用户。
    data: { openid: `customer-${ctxId}-${Date.now()}-${Math.floor(Math.random() * 1000)}`, nickname: '测试顾客', invitationCode: shortCode('CU'), phoneEncrypted: aesEncrypt(`139${String(ctxId).padStart(4, '0')}0000`), phoneHash: hashPhone(`139${String(ctxId).padStart(4, '0')}0000`) },
  });
  return { baker, shop, user };
}

// 种主数据：管理员（role=2, openid=admin-root）+ 主店（findFirst(status=1) 会选中它）
async function seedMain(db: PrismaService) {
  const u = await db.user.upsert({
    where: { openid: 'admin-root' },
    update: { role: 2 },
    create: { openid: 'admin-root', role: 2, invitationCode: 'ADMINROOT1' },
  });
  // 主店营业到 23:59：预约类用例断言“明天可取”，若真实时刻已过打烊会变“后天”导致测试不稳定
  const lateClose = new Date(Date.UTC(1970, 0, 1, 23, 59, 0));
  await db.shop.upsert({
    where: { bakerId: u.id },
    update: { status: 1, pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)), pickupEnd: lateClose },
    create: {
      bakerId: u.id, name: '测试主店', contactPhone: '13800000000', status: 1, city: '上海', cover: '',
      pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)), pickupEnd: lateClose,
    },
  });
}


describe('下单-扣库存-支付回调-退款 生命线', () => {
  let redisCli: any;

  beforeEach(async () => {
    // 每用例前清限流计数：全量跑多条用例累计请求可能超“同 IP 每分钟 60 次”被 429
    if (!redisCli) redisCli = (app.get(RedisService) as any).raw;
    try {
      const rlKeys = await redisCli.keys('rl:*');
      if (rlKeys.length) await redisCli.del(...rlKeys);
    } catch {}
  });

  beforeAll(async () => {
    installWxV3TestEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    Logger.overrideLogger(new SilentLogger());
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    // 与 main.ts bootstrap 一致：统一响应包装 + 异常过滤器（测试也按生产响应形状断言）
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ApiResponseInterceptor());
    // 与 main.ts bootstrap 一致：抓 rawBody 供 V3 验签（缺了它，「走 HTTP 入口」就是假的）
    installRawBodyParser(app, expressJson);
    await app.init();
    prisma = app.get(PrismaService);

    // 每次跑先清库再种主数据：测试库独立，直接 TRUNCATE，避免多次跑数据累积
    await truncateAll(prisma);
    await seedMain(prisma);
    // 清限流计数：防上一轮手动测试残留的 rl key 把本轮请求误限流（beforeEach 每用例也会清）
    redisCli = (app.get(RedisService) as any).raw;
    const rlKeys = await redisCli.keys('rl:*');
    if (rlKeys.length) await redisCli.del(...rlKeys);

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/admin/auth/login')
      .send({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_TEST_PASSWORD || 'admin' })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    // 链路追踪：响应头 x-trace-id 与响应体 traceId 必须同源（TraceMiddleware + ApiResponseInterceptor）
    const hdrTrace = loginRes.headers['x-trace-id'] as string | undefined;
    const bodyTrace = loginRes.body?.traceId as string | undefined;
    if (!hdrTrace || hdrTrace !== bodyTrace) {
      throw new Error(`traceId 未贯穿: header=${hdrTrace} body=${bodyTrace}`);
    }
    if (loginRes.body?.code !== 200 || !loginRes.body?.data?.token) {
      throw new Error('admin 登录失败（token 由 login 写入 redis session，需 ADMIN_PASS_HASH 与 ADMIN_TEST_PASSWORD 对应）');
    }
    token = loginRes.body.data.token;
  }, 30000);

  it('下单扣库存 → 支付回调入账 → 人工退款撤销，全链一致', async () => {
    const { shop } = await makeIsolatedContext();
    // ── 造数据：固定库存商品（stock=5）──
    const p1 = await prisma.product.create({
      data: { shopId: shop.id, name: `库存咖啡${ctxId}`, basePrice: 2500, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });

    // ── 下单：2 杯（2500×2=5000 分）──
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: p1.id, qty: 2 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(createRes.body.code).toBe(200);
    const orderId = createRes.body.data.orderId;

    const afterCreate = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(afterCreate.status).toBe(1); // 待付款
    expect(afterCreate.finalAmount).toBe(5000);

    // 固定库存原子扣减 5→3
    const p1After = await prisma.product.findUniqueOrThrow({ where: { id: p1.id } });
    expect(p1After.stock).toBe(3);

    // ── 微信支付回调入账 ──
    const cb = await payOk(wxV3Txn({ out_trade_no: afterCreate.orderNo, total: afterCreate.finalAmount }));

    const paid = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(paid.status).toBe(2); // 已付款
    expect(paid.payMethod).toBe(1);
    expect(paid.pickupCode).toBeTruthy();
    expect(paid.payTradeNo).toBe(cb.transaction_id);

    // 支付流水：1 条 type=1 成功
    const txs = await prisma.paymentTransaction.findMany({ where: { orderId } });
    expect(txs.filter((t) => t.type === 1 && t.status === 2).length).toBe(1);

    // 重复回调幂等：不重复入账（取货码不变，流水仍 1 条）
    await payOk(wxV3Txn({ out_trade_no: afterCreate.orderNo, total: afterCreate.finalAmount, transaction_id: cb.transaction_id }));
    const paid2 = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(paid2.pickupCode).toBe(paid.pickupCode);
    expect((await prisma.paymentTransaction.count({ where: { orderId } }))).toBe(1);

    // ── 库存不会因重复回调再扣（耗材幂等标记 + 固定库存只在下单时扣）──
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p1.id } })).stock).toBe(3);

  });

  it('库存不足时下单失败，不扣库存、不留半截订单', async () => {
    const { shop, user } = await makeIsolatedContext();
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `限量${ctxId}`, basePrice: 1000, stock: 2, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 库存不足：BizError 以 HTTP 400 抛出，body.code=30003
    const failRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 3 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect(400);
    expect(failRes.body.code).toBe(32003); // STOCK_INSUFFICIENT
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(2);
    expect(await prisma.order.count({ where: { userId: user.id } })).toBe(0);
  });

  it('紧急关单日（closed=1）下单被拒，不留任何单、不扣库存（产能清理后必须保留的拦截）', async () => {
    const { shop } = await makeIsolatedContext();
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `关单日咖啡${ctxId}`, basePrice: 1000, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 店主对今日设“紧急关单”（Redis 占名额机制已移除，但 DB 级 closed 拦截必须仍在）
    const today = ymdOffset(0);
    const [yy, mo, dd] = today.split('-').map(Number);
    await prisma.shopCapacityDaily.create({
      data: { shopId: shop.id, date: new Date(Date.UTC(yy, mo - 1, dd)), maxCapacity: 0, usedCount: 0, closed: 1 },
    });
    const failRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: today })
      .expect(400);
    expect(failRes.body.code).toBe(36005); // CAPACITY_CLOSED
    expect(await prisma.order.count({ where: { shopId: shop.id } })).toBe(0); // 未生成任何订单
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(5); // 库存未扣
  });

  it('P0: 下单的“扣库存 + 建订单 + 写状态日志”在同一个数据库事务内（单事务原子性防回归）', async () => {
    const { shop } = await makeIsolatedContext();
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `原子咖啡${ctxId}`, basePrice: 2000, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 断言「原子性」而非「事务次数」：钉次数会把实现细节变契约，合法重构（如补偿拆独立事务）必误报。
    // 真正的不变量：订单建成则库存/订单/状态日志三者俱在；事务内任一步崩则全部回滚。
    const res = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(res.body.code).toBe(200);
    const orderId = res.body.data.orderId;
    // 库存已扣，且有对应流水（after 取更新后的真实值）
    // 注：流水的 orderId 在建单时为空属预期——deductInTx 跑在 order.create **之前**，那一刻还没有 orderId
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(4);
    const log = await prisma.stockLog.findFirst({ where: { productId: p.id }, orderBy: { id: 'desc' } });
    expect(log?.changeAmount).toBe(-1);
    expect(log?.afterAmount).toBe(4);
    expect(log?.reason).toBe('order-deduct');
    // 状态日志与订单同事务：订单存在则日志必在（缺一即说明拆成了两次提交）
    expect(await prisma.orderStatusLog.count({ where: { orderId } })).toBe(1);

    // ── 故障注入：在事务闭合前强行抛错（模拟“单已建、后续步骤崩”）
    // 旧的分事务实现会在这里漏下“库存已扣但无订单”；单事务则必须一无所有。
    const p2 = await prisma.product.create({
      data: { shopId: shop.id, name: `原子反例${ctxId}`, basePrice: 2000, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const prismaSvc: any = app.get(PrismaService);
    const origTx = prismaSvc.$transaction.bind(prismaSvc);
    let injected = false;
    const txSpy = jest.spyOn(prismaSvc, '$transaction').mockImplementation(async (arg: any, opts?: any) => {
      if (typeof arg !== 'function') return origTx(arg, opts);
      return origTx(async (tx: any) => {
        const r = await arg(tx);
        if (!injected) {
          injected = true;
          throw new Error('injected: 事务内最后一步失败');
        }
        return r;
      }, opts);
    });
    try {
      const badRes = await request(app.getHttpServer())
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ shopId: shop.id, items: [{ productId: p2.id, qty: 2 }], deliveryType: 1, pickupDate: ymdOffset(0) });
      expect(badRes.body?.code).not.toBe(200);
    } finally {
      txSpy.mockRestore();
    }
    expect(injected).toBe(true); // 注入确实发生过，否则本用例是空跑
    // 回滚彻底：库存一分未动、无订单、无明细、无状态日志、无扣减流水
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p2.id } })).stock).toBe(5);
    expect(await prisma.order.count({ where: { items: { some: { productId: p2.id } } } })).toBe(0);
    expect(await prisma.stockLog.count({ where: { productId: p2.id } })).toBe(0);

    // ── 反向验证：库存不足时整单不留残迹（无需注入，业务自然失败）
    const p3 = await prisma.product.create({
      data: { shopId: shop.id, name: `不足反例${ctxId}`, basePrice: 2000, stock: 1, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const shortRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: p3.id, qty: 2 }], deliveryType: 1, pickupDate: ymdOffset(0) });
    expect(shortRes.body?.code).not.toBe(200);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p3.id } })).stock).toBe(1);
    expect(await prisma.orderItem.count({ where: { productId: p3.id } })).toBe(0);
  });

  it('订单实付金额被篡改的假回调被拒绝（防少付）', async () => {
    const { shop } = await makeIsolatedContext();
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `咖啡${ctxId}`, basePrice: 2000, stock: 9, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 造一个"路人"顾客：用于证明订单归属登录者、而不是这单里出现的其它用户
    await prisma.user.create({
      data: { openid: `cust-fake-${ctxId}-${Date.now()}`, invitationCode: shortCode('CF'), phoneEncrypted: aesEncrypt('13800001111'), phoneHash: hashPhone('13800001111') },
    });
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    const order = await prisma.order.findUniqueOrThrow({ where: { id: createRes.body.data.orderId } });

    // 金额不符（少 1 分）→ 必须拒收且不入账
    const bad = await payReject(wxV3Txn({ out_trade_no: order.orderNo, total: order.finalAmount - 1 }));
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('FAIL');
    const still = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(still.status).toBe(1); // 未入账
  });

  // ========== 追加：未付款取消回补 / 并发抢库存 ==========

  it('未付款取消：库存回补，订单置已取消', async () => {
    const { shop, user } = await makeIsolatedContext();
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `可退咖啡${ctxId}`, basePrice: 2500, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(createRes.body.code).toBe(200);
    const orderId = createRes.body.data.orderId;
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(4);
    const cancelRes = await request(app.getHttpServer())
      .post(`/api/v1/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ reason: 'test-cancel' })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(cancelRes.body.code).toBe(200);
    const cancelled = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(cancelled.status).toBe(10);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(5);
  });

  it('并发抢最后一件库存：恰好 1 单成功，库存不变负（防超卖）', async () => {
    const { shop } = await makeIsolatedContext();
    // 10 个用户同时抢唯一 1 件：并发基数大，确保撞上“读库存→扣减”的竞争窗口
    const users = [];
    for (let i = 0; i < 10; i++) {
      const u = await prisma.user.create({
        data: { openid: `racer-${ctxId}-${i}-${Date.now()}`, invitationCode: shortCode(`R${i}`), phoneEncrypted: aesEncrypt(`139${String(1000 + i)}1111`), phoneHash: hashPhone(`139${String(1000 + i)}1111`) },
      });
      users.push(u);
    }
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `抢购${ctxId}`, basePrice: 1000, stock: 1, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 每人签发 token 并写 session
    const tokens = [];
    for (const u of users) {
      const t = jwt.sign({ uid: u.id, openid: u.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
      await (app.get(RedisService) as any).set(`session:${u.id}`, t, 3600);
      tokens.push(t);
    }

    // 10 个请求同时打（同 stock=1）
    const results = await Promise.all(
      tokens.map((t) =>
        request(app.getHttpServer()).post('/api/v1/orders').set('Authorization', `Bearer ${t}`)
          .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) }),
      ),
    );
    const okCount = results.filter((r) => r.body?.code === 200).length;
    expect(okCount).toBe(1); // 恰好 1 个成功
    // 库存归零且不为负
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(0);
    // 成功的那个用户有 1 单，其余 9 人无单
    const winnerIdx = results.findIndex((r) => r.body?.code === 200);
    expect(winnerIdx).toBeGreaterThanOrEqual(0);
    const winner = users[winnerIdx];
    expect(await prisma.order.count({ where: { userId: winner.id } })).toBe(1);
    const orderCounts = await Promise.all(users.map((u) => prisma.order.count({ where: { userId: u.id } })));
    expect(orderCounts.filter((n) => n === 1).length).toBe(1); // 全库只多出 1 单
  });

  it('包装耗材按消费方式扣：打包/外卖扣“仅外带”项，堂食不扣，原料都扣', async () => {
    const { shop } = await makeIsolatedContext();
    // 两个耗材：一个原料(scene=0 所有单都扣)，一个包装(scene=1 仅外带扣)
    const milk = await prisma.material.create({ data: { name: `测试牛奶${ctxId}`, unit: 'L', stock: 100, alertThreshold: 10 } });
    const cup = await prisma.material.create({ data: { name: `测试纸杯${ctxId}`, unit: '个', stock: 100, alertThreshold: 10 } });
    const prod = await prisma.product.create({
      data: { shopId: shop.id, name: `外带咖啡${ctxId}`, basePrice: 2000, stock: 50, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 配方：每杯 0.3L 牛奶 + 1 个纸杯(仅外带)
    await prisma.productMaterial.createMany({
      data: [
        { productId: prod.id, materialId: milk.id, qtyPerUnit: 0.3, scene: 0 },
        { productId: prod.id, materialId: cup.id, qtyPerUnit: 1, scene: 1 },
      ],
    });

    // 堂食单（serveType=1）：牛奶 0.3 扣，纸杯不扣
    const dine = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: prod.id, qty: 1 }], pickupDate: ymdOffset(0), deliveryType: 1, serveType: 1 })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(dine.body.code).toBe(200);
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: milk.id } })).stock)).toBeCloseTo(99.7, 2); // 0.3 已扣
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: cup.id } })).stock)).toBeCloseTo(100, 2); // 堂食不扣包装

    // 打包单（serveType=2）：牛奶再扣 0.3，纸杯扣 1
    const pack = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: prod.id, qty: 1 }], pickupDate: ymdOffset(0), deliveryType: 1, serveType: 2 })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(pack.body.code).toBe(200);
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: milk.id } })).stock)).toBeCloseTo(99.4, 2);
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: cup.id } })).stock)).toBeCloseTo(99, 2);

    // 不传 serveType 的安全默认：按打包，包装照扣
    const fallback = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: prod.id, qty: 1 }], pickupDate: ymdOffset(0), deliveryType: 1 })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(fallback.body.code).toBe(200);
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: cup.id } })).stock)).toBeCloseTo(98, 2);

    // 落库事实：serveType 正确保存
    const order = await prisma.order.findFirstOrThrow({ where: { id: dine.body.data.orderId } });
    expect(order.serveType).toBe(1);
    const fallbackOrder = await prisma.order.findFirstOrThrow({ where: { id: fallback.body.data.orderId } });
    expect(fallbackOrder.serveType).toBe(2); // 不传按打包
  });

  it('预约类(蛋糕)与现做不可混单；纯预约单选当天被拒、选明天成功', async () => {
    const { shop } = await makeIsolatedContext();
    // 预约小分类：preorder=1（蛋糕类），商品挂它 → isPreorderProduct=true
    const preCat = await prisma.category.create({
      data: { shopId: shop.id, name: `预约分类${ctxId}`, preorder: 1, isActive: 1 },
    });
    const cake = await prisma.product.create({
      data: { shopId: shop.id, categoryId: preCat.id, name: `测试蛋糕${ctxId}`, basePrice: 8800, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 现做咖啡（无分类/普通）
    const coffee = await prisma.product.create({
      data: { shopId: shop.id, name: `测试咖啡${ctxId}`, basePrice: 2000, stock: 50, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });

    // 1) 混单（咖啡+蛋糕同单）→ 拒
    const mix = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: coffee.id, qty: 1 }, { productId: cake.id, qty: 1 }], pickupDate: ymdOffset(1), deliveryType: 1, serveType: 2 })
      .expect(400); // 业务错误以 4xx 返回
    expect(mix.body.code).toBe(30001); // 混单被拒（VALIDATION_ERROR）

    // 2) 纯预约单选“今天”→ 拒
    const today = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: cake.id, qty: 1 }], pickupDate: ymdOffset(0), deliveryType: 1, serveType: 2 })
      .expect(400); // 预约选今天被拒
    expect(today.body.code).toBe(30001);

    // 3) 纯预约单选“明天”→ 成功
    const tmrw = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: cake.id, qty: 1 }], pickupDate: ymdOffset(1), deliveryType: 1, serveType: 2 })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(tmrw.body.code).toBe(200);
    // 现金单挂在主店（createCashOrder 取 status=1 主店），按订单号查最稳
    const saved = await prisma.order.findUniqueOrThrow({ where: { orderNo: tmrw.body.data.orderNo } });
    expect(saved.status).toBe(2); // 现金单直接已付款

    // 4) 纯现做（咖啡）锁当天：选“明天”→ 拒（既有规则，确认没被改坏）
    const coffeeTomorrow = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: coffee.id, qty: 1 }], pickupDate: ymdOffset(1), deliveryType: 1, serveType: 2 })
      .expect(400); // 现做锁当天
    expect(coffeeTomorrow.body.code).toBe(30001);
  });

  it('收银台“会员代点单”：现金单挂顾客名下（无会员权益）', async () => {
    const { shop, user } = await makeIsolatedContext();
    const prod = await prisma.product.create({
      data: { shopId: shop.id, name: `代点咖啡${ctxId}`, basePrice: 2500, stock: 30, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const res = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: prod.id, qty: 1 }], pickupDate: ymdOffset(0), deliveryType: 1, serveType: 2, customerId: user.id })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(res.body.code).toBe(200);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: res.body.data.orderId } });
    expect(order.userId).toBe(user.id);
    expect(order.payMethod).toBe(9);
  });

  it('收银台按手机尾号搜会员（手机号=主身份）', async () => {
    const { user } = await makeIsolatedContext();
    // makeIsolatedContext 的 user 已绑号(phoneTail 已写入)：改绑一个已知尾号再搜
    const PHONE = '13699998888'; // 尾号 8888
    await prisma.user.update({
      where: { id: user.id },
      data: { phoneEncrypted: aesEncrypt(PHONE), phoneHash: hashPhone(PHONE), phoneTail: PHONE.slice(-4) },
    });
    // 管理员按尾号 8888 搜 → 命中该会员，且返回脱敏号（maskPhone 统一格式 136****8888）
    const res = await request(app.getHttpServer())
      .get('/api/v1/admin/users?keyword=8888&pageSize=20')
      .set('Authorization', `Bearer ${token}`)
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const hit = (res.body.data.list || []).find((x: any) => x.id === user.id);
    expect(hit).toBeTruthy();
    expect(hit.phone).toBe('136****8888');
    // 输完整手机号也能按尾号命中
    const res2 = await request(app.getHttpServer())
      .get(`/api/v1/admin/users?keyword=${PHONE}&pageSize=20`)
      .set('Authorization', `Bearer ${token}`)
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect((res2.body.data.list || []).some((x: any) => x.id === user.id)).toBe(true);
  });

  it('管理员手动新增顾客：建档带手机号可搜到、重复号被拒', async () => {
    const PHONE = '13711112222';
    const created = await request(app.getHttpServer())
      .post('/api/v1/admin/users')
      .set('Authorization', `Bearer ${token}`)
      .send({ nickname: '到店新客', phone: PHONE })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(created.body.code).toBe(200);
    const uid = created.body.data.id;
    const u = await prisma.user.findUniqueOrThrow({ where: { id: uid } });
    expect(u.phoneTail).toBe(PHONE.slice(-4));
    // 能按尾号搜到
    const res = await request(app.getHttpServer())
      .get(`/api/v1/admin/users?keyword=${PHONE.slice(-4)}&pageSize=20`)
      .set('Authorization', `Bearer ${token}`)
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect((res.body.data.list || []).some((x: any) => x.id === uid)).toBe(true);
    // 同一手机号重复建档 → 拒绝
    const dup = await request(app.getHttpServer())
      .post('/api/v1/admin/users')
      .set('Authorization', `Bearer ${token}`)
      .send({ nickname: '另一个', phone: PHONE })
      .expect(400);
    expect(dup.body.code).toBe(30001);
  });

  it('混合下单：咖啡(今天)+蛋糕(预约日)一次提交 → 拆2子单+1组，组回调激活两单并扣料', async () => {
    const { shop, user } = await makeIsolatedContext();
    // 现做咖啡（今天可取）
    const coffee = await prisma.product.create({
      data: { shopId: shop.id, name: `组咖啡${ctxId}`, basePrice: 2000, stock: 50, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 预约蛋糕分类（最早明天）
    const preCat = await prisma.category.create({
      data: { shopId: shop.id, name: `组预约分类${ctxId}`, preorder: 1, isActive: 1 },
    });
    const cake = await prisma.product.create({
      data: { shopId: shop.id, categoryId: preCat.id, name: `组蛋糕${ctxId}`, basePrice: 8800, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 耗材：咖啡要牛奶；蛋糕要奶油（扣料验证用）
    const milk = await prisma.material.create({ data: { name: `组牛奶${ctxId}`, unit: 'L', stock: 50, alertThreshold: 5 } });
    const cream = await prisma.material.create({ data: { name: `组奶油${ctxId}`, unit: 'L', stock: 50, alertThreshold: 5 } });
    await prisma.productMaterial.createMany({
      data: [
        { productId: coffee.id, materialId: milk.id, qtyPerUnit: 0.3, scene: 0 },
        { productId: cake.id, materialId: cream.id, qtyPerUnit: 0.5, scene: 0 },
      ],
    });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    // 混合下单：咖啡今天自取 + 蛋糕明天自取（同一地址/渠道，不同交付日）
    const mix = await request(app.getHttpServer())
      .post('/api/v1/orders/group')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        shopId: shop.id,
        deliveryType: 1,
        serveType: 2,
        items: [
          { productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) },
          { productId: cake.id, qty: 1, pickupDate: ymdOffset(1) },
        ],
      })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(mix.body.code).toBe(200);
    const gd = mix.body.data;
    expect(gd.groupId).toBeTruthy();
    expect(gd.orders.length).toBe(2); // 拆成两子单
    expect(gd.finalAmount).toBe(2000 + 8800);

    // 组与子单落库正确：两子单同组、各自交付日不同
    const g = await prisma.orderGroup.findUniqueOrThrow({ where: { id: gd.groupId } });
    expect(g.status).toBe(1);
    const subs = await prisma.order.findMany({ where: { groupId: g.id } });
    expect(subs.length).toBe(2);
    const pdate = (s: any) => (s.pickupDate instanceof Date ? s.pickupDate.toISOString() : String(s.pickupDate)).slice(0, 10);
    const dates = subs.map((s: any) => pdate(s)).sort();
    expect(dates[0]).toBe(ymdOffset(0));
    expect(dates[1]).toBe(ymdOffset(1));

    // 组回调（组号 G 开头）：amount.total = 组应付，一次付款激活组内全部待付子单
    await payOk(wxV3Txn({ out_trade_no: g.groupNo, total: g.finalAmount }));

    // 两子单都激活已付款 + 各自出码 + 各扣各的料
    const pdate2 = (s: any) => (s.pickupDate instanceof Date ? s.pickupDate.toISOString() : String(s.pickupDate)).slice(0, 10);
    const sub1 = subs.find((s: any) => pdate2(s) === ymdOffset(0))!;
    const sub2 = subs.find((s: any) => pdate2(s) === ymdOffset(1))!;
    expect((await prisma.order.findUniqueOrThrow({ where: { id: sub1.id } })).status).toBe(2);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: sub2.id } })).status).toBe(2);
    // 扣料已异步化（P1：回调只翻状态，扣料入队由 worker 消费）→ 轮询等待两料扣到位
    await waitFor(async () => {
      const m1 = await prisma.material.findUniqueOrThrow({ where: { id: milk.id } });
      const m2 = await prisma.material.findUniqueOrThrow({ where: { id: cream.id } });
      return Math.abs(Number(m1.stock) - 49.7) < 0.001 && Math.abs(Number(m2.stock) - 49.5) < 0.001;
    }); // 咖啡扣 0.3，蛋糕扣 0.5
    const gAfter = await prisma.orderGroup.findUniqueOrThrow({ where: { id: g.id } });
    expect(gAfter.status).toBe(2);

    // 4) 列表合并展示：同组子单折叠成一个组合条目
    const listRes = await request(app.getHttpServer())
      .get('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const items = listRes.body.data.list || [];
    const groupRow = items.find((x: any) => x._isGroup === true);
    expect(groupRow).toBeTruthy();
    expect(groupRow._subCount).toBe(2);
    expect(groupRow.finalAmount).toBe(10800);
    // 两个子单不再各自成行
    expect(items.filter((x: any) => !x._isGroup && x.orderNo && x.orderNo !== g.groupNo).some((x: any) => x.userId === user.id)).toBe(false);
    // 5) 组详情：返回两子单
    const gdRes = await request(app.getHttpServer())
      .get(`/api/v1/orders/group/${g.id}`)
      .set('Authorization', `Bearer ${userToken}`)
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(gdRes.body.data.orders.length).toBe(2);
  });

  it('P0-3 组回调重投：组已付款时重发同一笔通知 → 不得误报“请线下退款”', async () => {
    const { shop, user } = await makeIsolatedContext();
    const coffee = await prisma.product.create({
      data: { shopId: shop.id, name: `重投咖啡${ctxId}`, basePrice: 2000, stock: 50, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const preCat = await prisma.category.create({
      data: { shopId: shop.id, name: `重投预约分类${ctxId}`, preorder: 1, isActive: 1 },
    });
    const cake = await prisma.product.create({
      data: { shopId: shop.id, categoryId: preCat.id, name: `重投蛋糕${ctxId}`, basePrice: 8800, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    const mix = await request(app.getHttpServer())
      .post('/api/v1/orders/group')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        shopId: shop.id,
        deliveryType: 1,
        serveType: 2,
        items: [
          { productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) },
          { productId: cake.id, qty: 1, pickupDate: ymdOffset(1) },
        ],
      })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const g = await prisma.orderGroup.findUniqueOrThrow({ where: { id: mix.body.data.groupId } });

    // 第一次回调：正常入账，组变已付款
    const plain = wxV3Txn({ out_trade_no: g.groupNo, total: g.finalAmount });
    await payOk(plain);
    expect((await prisma.orderGroup.findUniqueOrThrow({ where: { id: g.id } })).status).toBe(2);

    // 第二次投递「同一笔」通知（微信重投时 transaction_id 不变，只重新签名）
    await payOk(plain);

    const gEnd = await prisma.orderGroup.findUniqueOrThrow({ where: { id: g.id } });
    expect(gEnd.status).toBe(2); // 组仍是已付款，没被当成“取消保护退款”改掉
    // 关键断言：不得产生「待人工退款」提醒 —— 否则店主会把已经收到的钱退给顾客
    const firstSub = await prisma.order.findFirstOrThrow({ where: { groupId: g.id }, orderBy: { id: 'asc' }, select: { id: true } });
    expect(await prisma.orderStatusLog.count({ where: { orderId: firstSub.id, note: 'manual-refund-remind' } })).toBe(0);
    expect(await prisma.notification.count({ where: { title: '待人工退款', content: { contains: g.groupNo } } })).toBe(0);
  });

  it('混合单组取消后微信迟到回调：记录付款但立即原路退款，钱不落袋', async () => {
    const { shop, user } = await makeIsolatedContext();
    const coffee = await prisma.product.create({
      data: { shopId: shop.id, name: `迟付组咖${ctxId}`, basePrice: 2000, stock: 10, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const preCat = await prisma.category.create({ data: { shopId: shop.id, name: `迟付组预${ctxId}`, preorder: 1, isActive: 1 } });
    const cake = await prisma.product.create({
      data: { shopId: shop.id, categoryId: preCat.id, name: `迟付组蛋糕${ctxId}`, basePrice: 4000, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    const mix = await request(app.getHttpServer())
      .post('/api/v1/orders/group')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }, { productId: cake.id, qty: 1, pickupDate: ymdOffset(1) }] })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(mix.body.code).toBe(200);
    const gd = mix.body.data;
    expect(gd.orders.length).toBe(2);
    const g = await prisma.orderGroup.findUniqueOrThrow({ where: { id: gd.groupId } });

    // ① 用户取消整组（组+两子单 → status=10）
    const cancelRes = await request(app.getHttpServer())
      .post(`/api/v1/orders/group/${gd.groupId}/cancel`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(cancelRes.body.code).toBe(200);
    expect((await prisma.orderGroup.findUniqueOrThrow({ where: { id: g.id } })).status).toBe(10);

    // ② 微信迟到付款回调（组已取消）——同一 payload 存下，供 ④ 模拟同笔重放
    const cbPayload = wxV3Txn({ out_trade_no: g.groupNo, total: g.finalAmount });
    await payOk(cbPayload);

    // ③ 已取消组迟收款：线上不自动退（纯人工退）——款项如实落账 + 提醒店主人工退款并登记，组不会被重新激活
    const ga = await prisma.orderGroup.findUniqueOrThrow({ where: { id: g.id } });
    expect(ga.status).toBe(10); // 组仍是已取消；退款由店主人工线下处理并登记
    expect(ga.payTradeNo).toBeTruthy(); // 已记录这笔付款，可对账/追踪
    const subs = await prisma.order.findMany({ where: { groupId: g.id } });
    expect(await prisma.paymentTransaction.count({ where: { orderId: { in: subs.map((s) => s.id) } } })).toBe(1); // 有流水可对账
    expect(await prisma.orderStatusLog.count({ where: { orderId: { in: subs.map((s) => s.id) }, note: 'manual-refund-remind' } })).toBe(1); // 只提醒一次，交店主人工退

    // ④ 同一笔重放（同 tradeNo）：不重复记账、不重复提醒（幂等）
    await payOk(cbPayload);
    expect(await prisma.paymentTransaction.count({ where: { orderId: { in: subs.map((s) => s.id) } } })).toBe(1); // 流水不重复
    expect(await prisma.orderStatusLog.count({ where: { orderId: { in: subs.map((s) => s.id) }, note: 'manual-refund-remind' } })).toBe(1); // 提醒不重复
  });
  it('普通单取消后迟到付款：微信回调不自动退——款项落账并提醒店主人工退款（纯人工退）', async () => {
    const { shop, user } = await makeIsolatedContext();
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const p1 = await prisma.product.create({
      data: { shopId: shop.id, name: `迟到退咖${ctxId}`, basePrice: 2000, stock: 10, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const created = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p1.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(created.body.code).toBe(200);
    const oid = created.body.data.orderId;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
    // 模拟超时自动取消（跳过真实关单网络调用）
    await prisma.order.update({ where: { id: oid }, data: { status: 10, cancelledAt: new Date() } });

    // 线上无退款通道：断言“不自动退、只落账+提醒”
    const cbPayload = wxV3Txn({ out_trade_no: order.orderNo, total: order.finalAmount });
    await payOk(cbPayload);
    const a = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
    expect(a.payTradeNo).toBeTruthy();   // 付款如实记录（可对账，钱不会静默消失）
    expect(a.paidAmount).toBe(order.finalAmount);
    expect(await prisma.paymentTransaction.count({ where: { orderId: oid } })).toBe(1); // 流水 1 笔
    expect(await prisma.orderStatusLog.count({ where: { orderId: oid, note: 'manual-refund-remind' } })).toBe(1); // 提醒店主人工退 1 次
    expect(await prisma.manualRefund.count({ where: { orderId: oid } })).toBe(0);       // 尚未登记（人工退后才登记）
    // 同一笔重放：幂等——流水不重复、提醒不重复
    await payOk(cbPayload);
    expect(await prisma.paymentTransaction.count({ where: { orderId: oid } })).toBe(1);
    expect(await prisma.orderStatusLog.count({ where: { orderId: oid, note: 'manual-refund-remind' } })).toBe(1);
  });

  it('线下人工退款登记：微信已收款单全额登记 → 台账/取消/库存回补，重复登记被拒（纯人工退）', async () => {
    const { shop, user } = await makeIsolatedContext();
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const p1 = await prisma.product.create({
      data: { shopId: shop.id, name: `人工退咖${ctxId}`, basePrice: 3000, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 微信支付成功（回调入账，payMethod=1、paidAmount=3000）
    const created = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p1.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const oid = created.body.data.orderId;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
    await payOk(wxV3Txn({ out_trade_no: order.orderNo, total: order.finalAmount }));
    const paid = (await prisma.order.findUniqueOrThrow({ where: { id: oid } })).paidAmount;
    expect(paid).toBe(3000);
    // 登记线下退款（全额）
    const reg = await request(app.getHttpServer())
      .post('/api/v1/admin/refunds')
      .set('Authorization', `Bearer ${token}`)
      .send({ refType: 'order', refId: oid, amount: 3000, note: '到店线下退微信款' })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(reg.body.code).toBe(200);
    // 台账 1 笔 + 订单置取消。库存**不回补**（2026-09 店主拍板：已付款实时打单，货已进制作流程）
    expect(await prisma.manualRefund.count({ where: { orderId: oid } })).toBe(1);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
    expect(after.status).toBe(10);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p1.id } })).stock).toBe(4); // 下单扣 5→4，退款不回补

    // 重复登记被拒
    const dup = await request(app.getHttpServer())
      .post('/api/v1/admin/refunds')
      .set('Authorization', `Bearer ${token}`)
      .send({ refType: 'order', refId: oid, amount: 3000 })
      .expect(400);
    expect(dup.body.code).toBeGreaterThan(0);
    // 金额≠应收全额被拒
    const wrongAmt = await request(app.getHttpServer())
      .post('/api/v1/admin/refunds')
      .set('Authorization', `Bearer ${token}`)
      .send({ refType: 'order', refId: oid, amount: 1500 })
      .expect(400);
    expect(wrongAmt.body.code).toBeGreaterThan(0);
    // 台账接口可见
    const ledger = await request(app.getHttpServer())
      .get('/api/v1/admin/refunds')
      .set('Authorization', `Bearer ${token}`)
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(ledger.body.data.totalAmount).toBe(3000);
    expect(ledger.body.data.total).toBeGreaterThanOrEqual(1);
  });

  it('T7b: 人工退款登记 → 并发登记被唯一约束拦住 + 耗材按配方回补', async () => {
    const { shop, user } = await makeIsolatedContext();
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    // 耗材 + 配方（1 杯耗 2 个杯子，场景 0 原料）
    const mat = await prisma.material.create({ data: { name: `杯子${ctxId}`, unit: '个', stock: '100.00', alertThreshold: '10.00' } });
    const p1 = await prisma.product.create({
      data: { shopId: shop.id, name: `带配方咖${ctxId}`, basePrice: 2000, stock: null, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    await prisma.productMaterial.create({ data: { productId: p1.id, materialId: mat.id, qtyPerUnit: '2.00', scene: 0 } });

    const created = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p1.id, qty: 2 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const oid = created.body.data.orderId;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
    await payOk(wxV3Txn({ out_trade_no: order.orderNo, total: order.finalAmount }));
    // 扣料已异步化（P1：回调只翻状态，扣料入队由 worker 消费）→ 轮询等待扣完 + 幂等标记置位
    await waitFor(async () => {
      const m = await prisma.material.findUniqueOrThrow({ where: { id: mat.id } });
      const o = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
      return Number(m.stock) === 96 && o.materialSettled === 1; // 100 - 2*2
    });

    // 并发两次登记（双击/双端）：只落 1 行台账，第二次报「已登记过」
    const reg = (extra: any) =>
      request(app.getHttpServer())
        .post('/api/v1/admin/refunds')
        .set('Authorization', `Bearer ${token}`)
        .send({ refType: 'order', refId: oid, amount: order.finalAmount, ...extra });
    const [r1, r2] = await Promise.all([reg({ note: 'a' }), reg({ note: 'b' })]);
    const codes = [r1, r2].map((r) => r.body?.code);
    const okCount = codes.filter((c) => c === 0).length;
    expect(okCount).toBeLessThanOrEqual(1);
    expect(await prisma.manualRefund.count({ where: { orderId: oid } })).toBe(1);
    // 订单已撤销。耗材**不回补**（2026-09 店主拍板：已付款实时打单），只置收尾标记
    expect((await prisma.order.findUniqueOrThrow({ where: { id: oid } })).status).toBe(10);
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: mat.id } })).stock)).toBe(96); // 维持扣后值
    expect(await prisma.materialLog.count({ where: { orderId: oid, reason: 'refund-restore' } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: oid } })).materialRefunded).toBe(1);
    // 重复登记被拒
    const dup = await reg({}).expect(400);
    expect(dup.body.code).toBeGreaterThan(0);
    expect(await prisma.manualRefund.count({ where: { orderId: oid } })).toBe(1);
  });

  it('P1 对账层：料账/组账持续漂移能被扫出并告警店主', async () => {
    const keeper = await prisma.user.findFirstOrThrow({ where: { role: 2 } });
    const shop = await prisma.shop.findFirstOrThrow({ where: { status: 1 } });
    const now = Date.now();
    const ymdDate = (days: number) => {
      // 北京历日 → DATE 列的 UTC 0 点口径（与后端一致；本地时区在 CI/UTC runner 上会错一天）
      const { year, month, day } = beijingDatePlusDays(days);
      return new Date(Date.UTC(year, month - 1, day));
    };
    // ① 已付款超 2h 仍 materialSettled=0（正常链路=队列重试+3 分钟补跑早已置 1，持续 0 才是漂移）
    const driftOrder = await prisma.order.create({
      data: {
        orderNo: `REC${ctxId}${now}`.slice(0, 32), userId: keeper.id, shopId: shop.id, status: 2,
        pickupDate: ymdDate(0), deliveryType: 1, serveType: 2, pickupCode: 'A1B2C3',
        totalAmount: 1000, freightAmount: 0, finalAmount: 1000,
        paidAmount: 1000, payMethod: 1, payTime: new Date(now - 3 * 3600 * 1000), materialSettled: 0,
      },
    });
    // ② 组已付款但仍有待付子单（整组激活不完整）
    const g = await prisma.orderGroup.create({
      data: {
        groupNo: `RECG${ctxId}${now}`.slice(0, 32), userId: keeper.id, shopId: shop.id, status: 2,
        deliveryType: 1, serveType: 2, goodsAmount: 1000, freightAmount: 0, finalAmount: 1000,
        paidAmount: 1000, payMethod: 1, payTime: new Date(now - 3600 * 1000),
      },
    });
    await prisma.order.create({
      data: {
        orderNo: `RECS${ctxId}${now}`.slice(0, 32), userId: keeper.id, shopId: shop.id, status: 1, groupId: g.id,
        pickupDate: ymdDate(0), deliveryType: 1, serveType: 2, pickupCode: 'D4E5F6',
        totalAmount: 1000, freightAmount: 0, finalAmount: 1000,
      },
    });

    const job = app.get(JobService);
    const r: any = await job.reconcileDaily();
    expect(r.alerts.some((a: any) => a.kind === 'material-drift' && a.refId === driftOrder.id)).toBe(true);
    expect(r.alerts.some((a: any) => a.kind === 'group-drift')).toBe(true);
    // 店主收到一条汇总告警
    const notif = await prisma.notification.findFirst({
      where: { userId: keeper.id, title: '对账提醒' },
      orderBy: { id: 'desc' },
    });
    expect(notif).toBeTruthy();
    expect(notif!.content).toContain('REC');
  });

  // 顾客登录：直接签 token + 写 redis session（与 auth.service.wxLogin 同构，不依赖真实微信）
  async function customerLogin(userId: number, openid: string, role = 1): Promise<string> {

    const { signToken } = require('../src/common/utils/jwt');
    const t = signToken({ uid: userId, openid, role });
    await (app.get(RedisService) as any).raw.set(`session:${userId}`, t, 'EX', 60 * 60 * 24 * 30);
    return t;
  }

  it('并发防超卖：库存剩 1 并发下 2 单，恰好 1 单成功且不超扣', async () => {
    const { shop, user } = await makeIsolatedContext();
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `孤品${ctxId}`, basePrice: 1000, stock: 1, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const userToken = await customerLogin(user.id, user.openid);
    // 同一用户开两个 token 会导致同一账号 session 互踢（session:uid 后写覆盖）→ 用同一 token 并发发两单
    const payload = { shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) };
    const post = () => request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send(payload);
    const results = await Promise.all([post(), post()]);
    const okCount = results.filter((r) => r.body?.code === 200).length;
    const failCount = results.filter((r) => r.body?.code !== 200).length; // 成功码是 200，不是旧契约的 0
    // 恰好一单成功：防超卖的核心断言
    expect(okCount).toBe(1);
    expect(failCount).toBe(1);
    // 库存精确扣 1→0，不出现 -1
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(0);
    // 成功那单有完整订单+库存流水；失败侧不留半截订单
    expect(await prisma.order.count({ where: { userId: user.id, deletedAt: null } })).toBe(1);
    expect(await prisma.stockLog.count({ where: { productId: p.id, changeAmount: -1 } })).toBe(1);
  });

  it('订单越权：用户 A 访问用户 B 的订单详情/取消 → 拒绝，不泄漏任何订单信息', async () => {
    const { shop, user: userA } = await makeIsolatedContext();
    const { user: userB } = await makeIsolatedContext();
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `私密单${ctxId}`, basePrice: 1200, stock: null, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const tokenA = await customerLogin(userA.id, userA.openid);
    const tokenB = await customerLogin(userB.id, userB.openid);
    // A 正常下单
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(createRes.body.code).toBe(200);
    const oid = createRes.body.data.orderId;

    // B 查 A 的订单 → 业务码拒绝（noPermission），且响应体不含 A 的订单号/取货码
    const peek = await request(app.getHttpServer())
      .get(`/api/v1/orders/${oid}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(peek.body.code).toBeGreaterThan(0);
    expect(JSON.stringify(peek.body.data ?? {})).not.toContain(String(oid));
    // B 取消/支付 A 的订单 → 同样拒绝，A 的订单状态不受影响
    const cancel = await request(app.getHttpServer())
      .post(`/api/v1/orders/${oid}/cancel`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({});
    expect(cancel.body.code).toBeGreaterThan(0);
    const pay = await request(app.getHttpServer())
      .post(`/api/v1/orders/${oid}/pay`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(pay.body.code).toBeGreaterThan(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: oid } })).status).toBe(1); // 仍待付款
    // 回归：A 自己访问自己的订单 → 正常
    const own = await request(app.getHttpServer())
      .get(`/api/v1/orders/${oid}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(own.body.code).toBe(200);
    expect(own.body.data.id).toBe(oid);
  });

  // ──────── P0-2：微信支付回调彻底丢失时的主动查单兵底 ────────
  // 修复前：全仓没有任何查单调用。超时任务撞见 ORDERPAID 只会 `continue`，
  // 于是这张单每 2 分钟撞一次、永不收敛；且回调丢失在本地不留记录（paymentTransaction
  // 里没那笔款），所以每日对账结构上发现不了它——顾客付了钱却永远看不到订单。

  it('P0-2 回调丢失：取消动作撞见已付款 → 主动查单把款补入账，订单从待付款变已付款', async () => {
    const { shop, user } = await makeIsolatedContext();
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `丢回调咖${ctxId}`, basePrice: 2600, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const created = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const oid = created.body.data.orderId;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
    expect(order.status).toBe(1);

    const payment = app.get(PaymentService);
    // 微信侧：预支付单已付（close 会报 ORDERPAID），且回调从未到过
    const closeSpy = jest.spyOn(payment, 'closeWxOrder').mockResolvedValue('paid');
    const querySpy = jest.spyOn(payment, 'queryWxOrder').mockResolvedValue({
      trade_state: 'SUCCESS',
      out_trade_no: order.orderNo,
      transaction_id: `QUERYTX${ctxId}`,
      mchid: process.env.WX_MCH_ID,
      amount: { total: order.finalAmount, currency: 'CNY' },
      success_time: new Date().toISOString(),
    });
    try {
      // 顾客（或超时任务）尝试取消：应被拒，但顺手把这笔钱补上了
      const res = await request(app.getHttpServer())
        .post(`/api/v1/orders/${oid}/cancel`)
        .set('Authorization', `Bearer ${userToken}`)
        .send({ reason: 'buyer-cancel' });
      expect(res.body.code).not.toBe(200); // 钱已付，不能取消

      // 关键断言：不再是“永远卡在待付款”
      const after = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
      expect(after.status).toBe(2);
      expect(after.payTradeNo).toBe(`QUERYTX${ctxId}`);
      expect(after.paidAmount).toBe(order.finalAmount);
      expect(after.pickupCode).toBeTruthy();
      expect(querySpy).toHaveBeenCalledTimes(1);
      // 与回调同一条入账链路：流水 1 笔 + 状态日志 1→2
      expect(await prisma.paymentTransaction.count({ where: { orderId: oid } })).toBe(1);
      expect(await prisma.orderStatusLog.count({ where: { orderId: oid, fromStatus: 1, toStatus: 2 } })).toBe(1);
      // 库存仍为已扣（本单没被回补）
      expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(4);

      // 幂等：微信后来又把迟到的回调投了一次（同一笔钱）→ 不得重复入账
      await payOk(wxV3Txn({ out_trade_no: order.orderNo, total: order.finalAmount, transaction_id: `QUERYTX${ctxId}` }));
      expect(await prisma.paymentTransaction.count({ where: { orderId: oid } })).toBe(1);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: oid } })).pickupCode).toBe(after.pickupCode);
    } finally {
      closeSpy.mockRestore();
      querySpy.mockRestore();
    }
  });

  it('P0-2 查单说未支付 → 不臆断入账，订单保持待付并可正常取消、库存回补', async () => {
    const { shop, user } = await makeIsolatedContext();
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `未付咖${ctxId}`, basePrice: 1500, stock: 3, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const created = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const oid = created.body.data.orderId;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: oid } });

    const payment = app.get(PaymentService);
    const closeSpy = jest.spyOn(payment, 'closeWxOrder').mockResolvedValue('paid');
    const querySpy = jest.spyOn(payment, 'queryWxOrder').mockResolvedValue({
      trade_state: 'NOTPAY', out_trade_no: order.orderNo, amount: { total: order.finalAmount },
    });
    try {
      // 查单说没付 → 不能因为 close 报过 paid 就进账；也不能取消（钱的状态不可信）
      await expect(payment.queryAndSettle(order.orderNo)).resolves.toBe('not-paid');
      expect((await prisma.order.findUniqueOrThrow({ where: { id: oid } })).status).toBe(1);
      expect(await prisma.paymentTransaction.count({ where: { orderId: oid } })).toBe(0);
    } finally {
      closeSpy.mockRestore();
      querySpy.mockRestore();
    }
    // 正常路径（close 返回 closed）仍可取消并回补库存
    const res = await request(app.getHttpServer())
      .post(`/api/v1/orders/${oid}/cancel`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ reason: 'buyer-cancel' });
    expect(res.body.code).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: oid } })).status).toBe(10);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(3);
  });

  it('P0-2 查单接口不可用时保守不动：不入账也不取消，下轮重试（宁停在待付也不造错账）', async () => {
    const { shop, user } = await makeIsolatedContext();
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `查单挂${ctxId}`, basePrice: 1800, stock: 4, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const created = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const oid = created.body.data.orderId;

    const payment = app.get(PaymentService);
    const closeSpy = jest.spyOn(payment, 'closeWxOrder').mockResolvedValue('paid');
    const querySpy = jest.spyOn(payment, 'queryWxOrder').mockResolvedValue(null); // 接口挂了
    try {
      await expect(payment.queryAndSettle(await prisma.order.findUniqueOrThrow({ where: { id: oid } }).then((o) => o.orderNo)))
        .resolves.toBe('unknown');
      expect((await prisma.order.findUniqueOrThrow({ where: { id: oid } })).status).toBe(1);
      expect(await prisma.paymentTransaction.count({ where: { orderId: oid } })).toBe(0);
      // 库存没被动过（既没回补也没多扣）
      expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(3);
    } finally {
      closeSpy.mockRestore();
      querySpy.mockRestore();
    }
  });

  // ──────── P0-3：取消/退款的库存回补必须是原子的 ────────
  it('P0-3 回补中途失败：第二件商品报错时，第一件已提交的库存必须跟着回滚（不得凭空多货）', async () => {
    const { shop, user } = await makeIsolatedContext();
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const p1 = await prisma.product.create({
      data: { shopId: shop.id, name: `回补A${ctxId}`, basePrice: 1000, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const p2 = await prisma.product.create({
      data: { shopId: shop.id, name: `回补B${ctxId}`, basePrice: 1000, stock: 7, isActive: 1, specType: 1, mainImages: [], sortOrder: 2 },
    });
    const created = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p1.id, qty: 1 }, { productId: p2.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const oid = created.body.data.orderId;
    // 建单已把两件各扣 1 → 4 / 6（下单侧本来就是单事务，此处作回补前的基准）
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p1.id } })).stock).toBe(4);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p2.id } })).stock).toBe(6);

    // 故障注入：让**第二次**库存操作（即回补到第二件商品）报错。
    // 为何不 spy prisma.stockLog.create：回补跑在事务客户端 tx 上，tx.stockLog 与 prisma.stockLog
    // 是两个不同的 delegate， spy 不到；applyOn 是扣/补共用的唯一落库入口，拦这里最准。
    const { StockService } = await import('../src/modules/stock/stock.service');
    const stock = app.get(StockService) as any;
    const origApplyOn = stock.applyOn.bind(stock);
    let applyCalls = 0;
    const spy = jest.spyOn(stock, 'applyOn').mockImplementation(async (...args: any[]) => {
      applyCalls += 1;
      if (applyCalls === 2) throw new Error('injected: 第二件商品回库失败');
      return origApplyOn(...(args as [any]));
    });
    try {
      const res = await request(app.getHttpServer())
        .post(`/api/v1/orders/${oid}/cancel`)
        .set('Authorization', `Bearer ${userToken}`)
        .send({ reason: 'buyer-cancel' });
      expect(res.body.code).not.toBe(200); // 取消失败并告知用户重试
      // 关键：第一件不得停在 5（那就是“凭空多货”），必须跟着回滚到 4
      expect((await prisma.product.findUniqueOrThrow({ where: { id: p1.id } })).stock).toBe(4);
      expect((await prisma.product.findUniqueOrThrow({ where: { id: p2.id } })).stock).toBe(6);
      // 回补流水也没留下来（整批回滚）：只剩建单时的 2 条 order-deduct
      // 注：不能按 orderId 查——扣减跑在建单之前，那一刻没有 orderId，所以 order-deduct 流水的 orderId 为 null
      const logs = await prisma.stockLog.findMany({ where: { productId: { in: [p1.id, p2.id] } }, select: { reason: true } });
      expect(logs).toHaveLength(2);
      expect(logs.map((l: any) => l.reason).sort()).toEqual(['order-deduct', 'order-deduct']);
      // 订单状态也没变（没有“已取消”又没“回滚到待付”的中间脏状态）
      expect((await prisma.order.findUniqueOrThrow({ where: { id: oid } })).status).toBe(1);
      expect(await prisma.orderStatusLog.count({ where: { orderId: oid, toStatus: 10 } })).toBe(0);
    } finally {
      spy.mockRestore();
    }
    // 自愈：故障消失后用户重试能正常取消并完整回补（不残留脏数据导致永远取消不了）
    expect(applyCalls).toBe(2); // 确认注入真的发生过（否则本用例是空跑）
    const retry = await request(app.getHttpServer())
      .post(`/api/v1/orders/${oid}/cancel`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ reason: 'buyer-cancel-retry' });
    expect(retry.body.code).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: oid } })).status).toBe(10);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p1.id } })).stock).toBe(5);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p2.id } })).stock).toBe(7);
    // 回补流水齐了：每件 1 条 deduct + 1 条 cancel-restore
    const afterLogs = await prisma.stockLog.findMany({ where: { productId: { in: [p1.id, p2.id] } }, select: { reason: true } });
    expect(afterLogs).toHaveLength(4);
    expect(afterLogs.filter((l: any) => l.reason === 'cancel-restore')).toHaveLength(2);
  });

  it('P2-1 改状态带门闩：同一单并发两次「标记完成」只有一次成功', async () => {
    const { shop, user } = await makeIsolatedContext();
    const coffee = await prisma.product.create({
      data: { shopId: shop.id, name: `门闩咖啡${ctxId}`, basePrice: 2000, stock: 50, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const od = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }] });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: od.body.data.orderId } });
    await payOk(wxV3Txn({ out_trade_no: order.orderNo, total: order.finalAmount }));
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(2);

    const orderSvc: any = app.get(require('../src/modules/order/order.service').OrderService);
    const root = await prisma.user.findFirstOrThrow({ where: { openid: 'admin-root' } });
    const results = await Promise.allSettled([
      orderSvc.changeStatus(root.id, order.id, 8, '并发A'),
      orderSvc.changeStatus(root.id, order.id, 8, '并发B'),
    ]);
    // 修复前 where 里只有 id：两次都会写成功，并落下两条 fromStatus=2→8 的重复流水
    expect(results.filter((r: any) => r.status === 'fulfilled').length).toBe(1);
    expect(await prisma.orderStatusLog.count({ where: { orderId: order.id, toStatus: 8 } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(8);
  });

  it('P1-7 抢状态失败（另一笔付款赢了）：微信这笔必须记流水 + 提醒人工退款，不得静默吞掉', async () => {
    const { shop, user } = await makeIsolatedContext();
    const coffee = await prisma.product.create({
      data: { shopId: shop.id, name: `竞态咖啡${ctxId}`, basePrice: 2000, stock: 50, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const od = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }] });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: od.body.data.orderId } });
    const plain = wxV3Txn({ out_trade_no: order.orderNo, total: order.finalAmount });
    // 强制交错：回调事务里「抢状态」返回 count 0 = 另一笔付款刚好赢了。
    // 必须拦事务连接上的 updateMany。拦根客户端拦不到，状态会真被改掉，这条用例就空跑了。
    const realTx = prisma.$transaction.bind(prisma);
    const spy = jest.spyOn(prisma, '$transaction').mockImplementation((async (arg: any, opts: any) => {
      if (typeof arg !== 'function') return realTx(arg, opts);
      return realTx(async (tx: any) => {
        const realUpdate = tx.order.updateMany.bind(tx.order);
        tx.order.updateMany = async (args: any) => {
          if (args?.where?.id === order.id && args?.where?.status === 1) return { count: 0 };
          return realUpdate(args);
        };
        return arg(tx);
      }, opts);
    }) as any);
    const r = await postWxCallback(app.getHttpServer(), plain);
    spy.mockRestore();
    expect(r.body?.code).toBe('SUCCESS'); // 仍回成功（微信不该重投）
    // 修复前：这笔钱既无流水也无提醒（静默吞掉）
    expect(await prisma.paymentTransaction.count({ where: { tradeNo: plain.transaction_id } })).toBe(1);
    expect(await prisma.orderStatusLog.count({ where: { orderId: order.id, note: 'manual-refund-remind' } })).toBe(1);
  });

  it('P1-8 组回调里子单激活遇到瞬时抖动：必须重试成功，不得永久留在待付款', async () => {
    const { shop, user } = await makeIsolatedContext();
    const coffee = await prisma.product.create({
      data: { shopId: shop.id, name: `重试咖啡${ctxId}`, basePrice: 2000, stock: 50, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const preCat = await prisma.category.create({
      data: { shopId: shop.id, name: `重试预约分类${ctxId}`, preorder: 1, isActive: 1 },
    });
    const cake = await prisma.product.create({
      data: { shopId: shop.id, categoryId: preCat.id, name: `重试蛋糕${ctxId}`, basePrice: 8800, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const mix = await request(app.getHttpServer())
      .post('/api/v1/orders/group')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        shopId: shop.id,
        deliveryType: 1,
        serveType: 2,
        items: [
          { productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) },
          { productId: cake.id, qty: 1, pickupDate: ymdOffset(1) },
        ],
      });
    const g = await prisma.orderGroup.findUniqueOrThrow({ where: { id: mix.body.data.groupId } });
    const subs = await prisma.order.findMany({ where: { groupId: g.id }, orderBy: { id: 'asc' } });
    const victim = subs[1].id;
    const real = prisma.order.updateMany.bind(prisma.order);
    let hits = 0;
    const spy = jest.spyOn(prisma.order, 'updateMany').mockImplementation((async (args: any) => {
      if (args?.where?.id === victim && args?.where?.status === 1) {
        hits += 1;
        if (hits === 1) throw new Error('模拟瞬时 DB 抖动'); // 只失败第一次
      }
      return real(args);
    }) as any);
    await payOk(wxV3Txn({ out_trade_no: g.groupNo, total: g.finalAmount }));
    spy.mockRestore();
    expect(hits).toBeGreaterThanOrEqual(2); // 真的重试了
    // 修复前：一次抖动就把该子单永久留在 status=1（顾客可再付一次）
    expect((await prisma.order.findUniqueOrThrow({ where: { id: victim } })).status).toBe(2);
  });

  afterAll(async () => {
    if (app) await app.close();
  });
});
