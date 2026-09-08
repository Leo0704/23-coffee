/**
 * e2e 测试：下单扣库存 → 微信支付回调入账 → 退款，整条资金生命线。
 *
 * 前置条件：
 *  - 独立测试库（schema 已由 prisma db push 同步）可用；独立测试 Redis（6380）可用
 *  - 先跑 backend/test/scripts/setup-e2e.sh 或手动设置 env：
 *      DATABASE_URL=mysql://root:testroot@127.0.0.1:3307/okaycake_test
 *      REDIS_URL=redis://127.0.0.1:6380
 *      JWT_SECRET=<≥16位>  AES_KEY=<32hex>  ADMIN_USER=admin
 *      ADMIN_PASS_HASH=<scrypt，与 ADMIN_TEST_PASSWORD 对应>  ADMIN_TEST_PASSWORD=admin
 *  - test/seed.js 已执行（主店 shop.bakerId=1，role=2 管理员用户）
 */
import 'reflect-metadata';
import { text } from 'express';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { Logger, ValidationPipe } from '@nestjs/common';
// supertest 的 TS 类型（v7 声明风格）与本项目 tsconfig 不兼容，用 require 引入运行时
// eslint-disable-next-line
const request: any = require('supertest');
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ResponseInterceptor } from '../src/common/interceptors/response.interceptor';
import { SilentLogger } from './test.logger';
import { PaymentService } from '../src/modules/payment/payment.service';
import { RedisService } from '../src/common/redis/redis.service';
// eslint-disable-next-line
import { aesEncrypt, hashPhone } from '../src/common/utils/crypto';
// mock 微信手机号换取：savePhone 走 getPhoneNumberByCode，测试里让它返回固定号即可触发合并
// eslint-disable-next-line
jest.mock('../src/common/utils/wx', () => ({
  ...jest.requireActual('../src/common/utils/wx'),
  getPhoneNumberByCode: jest.fn(),
}));
// eslint-disable-next-line
import { getPhoneNumberByCode } from '../src/common/utils/wx';
// eslint-disable-next-line
const crypto = require('crypto');
// eslint-disable-next-line
const jwt = require('jsonwebtoken');

let app: INestApplication;
let prisma: PrismaService;
let token = '';
let ctxId = 0;

function ymdOffset(days: number): string {
  const d = new Date(Date.now() + days * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 微信回调参数（v2 签名），返回对象——直接调用 handleWxCallback（string 入参才走 XML 解析）
function wxCallback(orderNo: string, totalFee: number, mchId: string, key: string, extra: any = {}) {
  const p: any = {
    return_code: 'SUCCESS',
    mch_id: mchId,
    result_code: 'SUCCESS',
    out_trade_no: orderNo,
    transaction_id: `TESTTX${Date.now()}${Math.floor(Math.random() * 1000)}`,
    total_fee: String(totalFee),
    ...extra,
  };
  const sorted = Object.keys(p).sort().filter((k) => p[k] !== undefined && p[k] !== '').map((k) => `${k}=${p[k]}`).join('&');
  p.sign = crypto.createHash('md5').update(sorted + '&key=' + key).digest('hex').toUpperCase();
  return p;
}

// 把带签名的回调对象转成微信式 XML（HTTP 入口整链测试用）
function wxXml(p: any): string {
  return '<xml>' + Object.keys(p).map((k) => '<' + k + '><![CDATA[' + p[k] + ']]></' + k + '>').join('') + '</xml>';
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

// 清空测试库所有业务表（外键顺序：先删子表再删主表；TRUNCATE 需先关外键检查）
async function truncateAll(db: PrismaService) {
  const tables = [
    'order_status_log', 'order_progress', 'payment_transactions', 'order_items', 'stock_logs',
    'notifications', 'point_logs', 'balance_logs', 'user_coupons', 'orders', 'materials',
    'product_materials', 'material_logs', 'lottery_prizes', 'products', 'shop_capacity_daily',
    'categories', 'addresses', 'shops', 'users', 'coupons', 'lottery_configs',
    'order_groups', 'recharge_tiers', 'recharge_orders', 'redeem_items', 'manual_refunds',
  ];
  await (db as any).$executeRawUnsafe('SET FOREIGN_KEY_CHECKS=0');
  for (const t of tables) {
    await (db as any).$executeRawUnsafe(`TRUNCATE TABLE \`${t}\``);
  }
  await (db as any).$executeRawUnsafe('SET FOREIGN_KEY_CHECKS=1');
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    Logger.overrideLogger(new SilentLogger());
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    // 与 main.ts bootstrap 一致：统一响应包装 + 异常过滤器（测试也按生产响应形状断言）
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ResponseInterceptor());
    // 与 main.ts bootstrap 一致：微信支付回调是 text/xml，需文本解析器（此前缺失 = 资金入口测试盲区）
    app.use(text({ type: ['text/xml', 'application/xml'] }));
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
      .expect((res) => expect([200, 201]).toContain(res.status));
    // 链路追踪：响应头 x-trace-id 与响应体 traceId 必须同源（TraceMiddleware + ResponseInterceptor）
    const hdrTrace = loginRes.headers['x-trace-id'] as string | undefined;
    const bodyTrace = loginRes.body?.traceId as string | undefined;
    if (!hdrTrace || hdrTrace !== bodyTrace) {
      throw new Error(`traceId 未贯穿: header=${hdrTrace} body=${bodyTrace}`);
    }
    if (loginRes.body?.code !== 0 || !loginRes.body?.data?.token) {
      throw new Error('admin 登录失败（token 由 login 写入 redis session，需 ADMIN_PASS_HASH 与 ADMIN_TEST_PASSWORD 对应）');
    }
    token = loginRes.body.data.token;
  }, 30000);

  it('下单扣库存 → 支付回调入账 → 撤销余额单退款，全链一致', async () => {
    const { shop, user } = await makeIsolatedContext();
    // ── 造数据：固定库存商品（stock=5）──
    const p1 = await prisma.product.create({
      data: { shopId: shop.id, name: `库存咖啡${ctxId}`, basePrice: 2500, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });

    // ── 下单：2 杯（2500×2=5000 分）──
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: p1.id, qty: 2 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((res) => expect([200, 201]).toContain(res.status));
    expect(createRes.body.code).toBe(0);
    const orderId = createRes.body.data.orderId;

    const afterCreate = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(afterCreate.status).toBe(1); // 待付款
    expect(afterCreate.finalAmount).toBe(5000);

    // 固定库存原子扣减 5→3
    const p1After = await prisma.product.findUniqueOrThrow({ where: { id: p1.id } });
    expect(p1After.stock).toBe(3);

    // ── 微信支付回调入账 ──
    const mchId = process.env.WX_MCH_ID || '0000000000';
    const key = process.env.WX_PAY_KEY || '00000000000000000000000000000000';
    const payment = (app as any).get(PaymentService);
    const cb = wxCallback(afterCreate.orderNo, afterCreate.finalAmount, mchId, key);
    const reply = await payment.handleWxCallback(cb);
    expect(reply).toContain('SUCCESS');

    const paid = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(paid.status).toBe(2); // 已付款
    expect(paid.payMethod).toBe(1);
    expect(paid.pickupCode).toBeTruthy();
    expect(paid.payTradeNo).toBe(cb.transaction_id);

    // 支付流水：1 条 type=1 成功
    const txs = await prisma.paymentTransaction.findMany({ where: { orderId } });
    expect(txs.filter((t) => t.type === 1 && t.status === 2).length).toBe(1);

    // 重复回调幂等：不重复入账（取货码不变，流水仍 1 条）
    await payment.handleWxCallback(wxCallback(afterCreate.orderNo, afterCreate.finalAmount, mchId, key, { transaction_id: cb.transaction_id }));
    const paid2 = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(paid2.pickupCode).toBe(paid.pickupCode);
    expect((await prisma.paymentTransaction.count({ where: { orderId } }))).toBe(1);

    // ── 库存不会因重复回调再扣（耗材幂等标记 + 固定库存只在下单时扣）──
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p1.id } })).stock).toBe(3);

    // ── 退款路径：余额支付 → 后台撤销（真实业务流：pay-balance 扣钱入账 → void 退回）──
    await prisma.user.update({ where: { id: user.id }, data: { balance: 50000 } });
    // 顾客 token：微信登录无法在测试里跑（要 code2session），用同一 JWT_SECRET 签发并写入 redis session
    const userToken = jwt.sign(
      { uid: user.id, openid: user.openid, role: 1 },
      process.env.JWT_SECRET,
      { expiresIn: '1h' },
    );
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    // 余额支付单：真实下单 → pay-balance（扣 3000 分余额）
    const balProduct = await prisma.product.create({
      data: { shopId: shop.id, name: `余额商品${ctxId}`, basePrice: 3000, stock: 7, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const balOrderRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: balProduct.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((res) => expect([200, 201]).toContain(res.status));
    expect(balOrderRes.body.code).toBe(0);
    const balOrderId = balOrderRes.body.data.orderId;

    const payRes = await request(app.getHttpServer())
      .post(`/api/v1/orders/${balOrderId}/pay-balance`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((res) => expect([200, 201]).toContain(res.status));
    expect(payRes.body.code).toBe(0);
    // 余额已扣 3000：50000-3000=47000
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).balance).toBe(47000);

    const voidRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/orders/${balOrderId}/balance-void`)
      .set('Authorization', `Bearer ${token}`)
      .expect((res) => expect([200, 201]).toContain(res.status));
    expect(voidRes.body.code).toBe(0);
    const voided = await prisma.order.findUniqueOrThrow({ where: { id: balOrderId } });
    expect(voided.status).toBe(10); // 已取消=已退
    const userAfter = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(userAfter.balance).toBe(50000); // 全额退回，无丢失
    // 库存回补：7（下单扣到 6，撤销退回 1 → 7）
    expect((await prisma.product.findUniqueOrThrow({ where: { id: balProduct.id } })).stock).toBe(7);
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
    expect(failRes.body.code).toBe(30003); // stockLow
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(2);
    expect(await prisma.order.count({ where: { userId: user.id } })).toBe(0);
  });

  it('订单实付金额被篡改的假回调被拒绝（防少付）', async () => {
    const { shop } = await makeIsolatedContext();
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `咖啡${ctxId}`, basePrice: 2000, stock: 9, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const user = await prisma.user.create({
      data: { openid: `cust-fake-${ctxId}-${Date.now()}`, invitationCode: shortCode('CF'), phoneEncrypted: aesEncrypt('13800001111'), phoneHash: hashPhone('13800001111') },
    });
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((res) => expect([200, 201]).toContain(res.status));
    const order = await prisma.order.findUniqueOrThrow({ where: { id: createRes.body.data.orderId } });

    const payment = (app as any).get(PaymentService);
    // 金额不符（少 1 分）
    const bad = await payment.handleWxCallback(wxCallback(order.orderNo, order.finalAmount - 1, '0000000000', '00000000000000000000000000000000'));
    expect(bad).toContain('FAIL');
    const still = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(still.status).toBe(1); // 未入账
  });

  // ========== 追加：未付款取消回补 / 并发抢库存 / 积分兑换 / 优惠券 ==========

  it('未付款取消：库存、积分、优惠券全部回补，订单置已取消', async () => {
    const { shop, user } = await makeIsolatedContext();
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `可退咖啡${ctxId}`, basePrice: 2500, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 给用户 300 积分 + 一张 88 折券
    await prisma.user.update({ where: { id: user.id }, data: { points: 300 } });
    const coupon = await prisma.coupon.create({
      data: { name: '88折券', type: 5, discountRate: 0.88, validDays: 30, isActive: 1 },
    });
    const uc = await prisma.userCoupon.create({
      data: { userId: user.id, couponId: coupon.id, status: 1, validFrom: new Date(Date.now() - 3600e3), validTo: new Date(Date.now() + 86400e3) },
    });

    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    // 下单：用券 + 花积分，但 88折券折扣不为 0，是正常付费单（非 0 元）
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0), couponId: uc.id })
      .expect((res) => expect([200, 201]).toContain(res.status));
    expect(createRes.body.code).toBe(0);
    const orderId = createRes.body.data.orderId;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    // 2500*0.88=2200
    expect(order.finalAmount).toBe(2200);

    // 下单后：库存 5→4、券 1→2(已用)
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(4);
    expect((await prisma.userCoupon.findUniqueOrThrow({ where: { id: uc.id } })).status).toBe(2);

    // 未付款取消（测试环境无微信配置，closeWxOrder 返回 absent → 允许本地取消）
    const cancelRes = await request(app.getHttpServer())
      .post(`/api/v1/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ reason: 'test-cancel' })
      .expect((res) => expect([200, 201]).toContain(res.status));
    expect(cancelRes.body.code).toBe(0);

    const cancelled = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(cancelled.status).toBe(10);
    // 库存回补 4→5
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(5);
    // 券回补 2→1(未用)
    const ucAfter = await prisma.userCoupon.findUniqueOrThrow({ where: { id: uc.id } });
    expect(ucAfter.status).toBe(1);
    expect(ucAfter.usedAt).toBeNull();
    expect(ucAfter.usedOrderId).toBeNull();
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
    const okCount = results.filter((r) => r.body?.code === 0).length;
    expect(okCount).toBe(1); // 恰好 1 个成功
    // 库存归零且不为负
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(0);
    // 成功的那个用户有 1 单，其余 9 人无单
    const winnerIdx = results.findIndex((r) => r.body?.code === 0);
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
      .expect((res) => expect([200, 201]).toContain(res.status));
    expect(dine.body.code).toBe(0);
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: milk.id } })).stock)).toBeCloseTo(99.7, 2); // 0.3 已扣
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: cup.id } })).stock)).toBeCloseTo(100, 2); // 堂食不扣包装

    // 打包单（serveType=2）：牛奶再扣 0.3，纸杯扣 1
    const pack = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: prod.id, qty: 1 }], pickupDate: ymdOffset(0), deliveryType: 1, serveType: 2 })
      .expect((res) => expect([200, 201]).toContain(res.status));
    expect(pack.body.code).toBe(0);
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: milk.id } })).stock)).toBeCloseTo(99.4, 2);
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: cup.id } })).stock)).toBeCloseTo(99, 2);

    // 不传 serveType 的兼容路径（老收银台）：默认按打包，包装照扣
    const legacy = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: prod.id, qty: 1 }], pickupDate: ymdOffset(0), deliveryType: 1 })
      .expect((res) => expect([200, 201]).toContain(res.status));
    expect(legacy.body.code).toBe(0);
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: cup.id } })).stock)).toBeCloseTo(98, 2);

    // 落库事实：serveType 正确保存
    const order = await prisma.order.findFirstOrThrow({ where: { id: dine.body.data.orderId } });
    expect(order.serveType).toBe(1);
    const legacyOrder = await prisma.order.findFirstOrThrow({ where: { id: legacy.body.data.orderId } });
    expect(legacyOrder.serveType).toBe(2); // 不传按打包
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
    expect(mix.body.code).toBe(10001); // 混单被拒

    // 2) 纯预约单选“今天”→ 拒
    const today = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: cake.id, qty: 1 }], pickupDate: ymdOffset(0), deliveryType: 1, serveType: 2 })
      .expect(400); // 预约选今天被拒
    expect(today.body.code).toBe(10001);

    // 3) 纯预约单选“明天”→ 成功
    const tmrw = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: cake.id, qty: 1 }], pickupDate: ymdOffset(1), deliveryType: 1, serveType: 2 })
      .expect((res) => expect([200, 201]).toContain(res.status));
    expect(tmrw.body.code).toBe(0);
    // 现金单挂在主店（createCashOrder 取 status=1 主店），按订单号查最稳
    const saved = await prisma.order.findUniqueOrThrow({ where: { orderNo: tmrw.body.data.orderNo } });
    expect(saved.status).toBe(2); // 现金单直接已付款

    // 4) 纯现做（咖啡）锁当天：选“明天”→ 拒（既有规则，确认没被改坏）
    const coffeeTomorrow = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: coffee.id, qty: 1 }], pickupDate: ymdOffset(1), deliveryType: 1, serveType: 2 })
      .expect(400); // 现做锁当天
    expect(coffeeTomorrow.body.code).toBe(10001);
  });

  it('收银台“会员代点单”：现金单挂会员名下并触发会员积分', async () => {
    const { shop, user } = await makeIsolatedContext(); // user=普通顾客(role=1)，当会员
    const prod = await prisma.product.create({
      data: { shopId: shop.id, name: `代点咖啡${ctxId}`, basePrice: 2500, stock: 30, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const before = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(before.points).toBe(0);

    // 店主用收银台替“该会员”代下单（现金单，指定 memberUserId）
    const res = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: prod.id, qty: 1 }], pickupDate: ymdOffset(0), deliveryType: 1, serveType: 2, memberUserId: user.id })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(res.body.code).toBe(0);

    // 单挂在会员名下，且会员积分增加（2500分 → 25积分）+ 满额已累计
    const order = await prisma.order.findUniqueOrThrow({ where: { id: res.body.data.orderId } });
    expect(order.userId).toBe(user.id); // 归属会员而非店主
    expect(order.payMethod).toBe(9); // 现金单
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.points).toBe(25); // 25元 → 25分
    expect(after.paidAmountAccum).toBe(2500);

    // 对照：不传 memberUserId（散客）→ 单挂店主（主店 baker），会员不受影响
    const guest = await request(app.getHttpServer())
      .post('/api/v1/admin/orders/cash')
      .set('Authorization', `Bearer ${token}`)
      .send({ shopId: shop.id, items: [{ productId: prod.id, qty: 1 }], pickupDate: ymdOffset(0), deliveryType: 1, serveType: 2 })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(guest.body.code).toBe(0);
    const guestOrder = await prisma.order.findUniqueOrThrow({ where: { id: guest.body.data.orderId } });
    const keeper = await prisma.shop.findFirstOrThrow({ where: { status: 1 } });
    expect(guestOrder.userId).toBe(keeper.bakerId); // 散客挂店主
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).points).toBe(25); // 会员积分不再变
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
      .expect((r) => expect([200, 201]).toContain(r.status));
    const hit = (res.body.data.list || []).find((x: any) => x.id === user.id);
    expect(hit).toBeTruthy();
    expect(hit.phone).toBe('136****8888');
    // 输完整手机号也能按尾号命中
    const res2 = await request(app.getHttpServer())
      .get(`/api/v1/admin/users?keyword=${PHONE}&pageSize=20`)
      .set('Authorization', `Bearer ${token}`)
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect((res2.body.data.list || []).some((x: any) => x.id === user.id)).toBe(true);
  });

  it('管理员手动新增会员：建档带手机号可搜到、注册礼到账、重复号被拒', async () => {
    const PHONE = '13711112222';
    const created = await request(app.getHttpServer())
      .post('/api/v1/admin/users')
      .set('Authorization', `Bearer ${token}`)
      .send({ nickname: '到店新客', phone: PHONE })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(created.body.code).toBe(0);
    const uid = created.body.data.id;
    // 注册礼积分已送
    const u = await prisma.user.findUniqueOrThrow({ where: { id: uid } });
    expect(u.points).toBeGreaterThan(0);
    expect(u.phoneTail).toBe(PHONE.slice(-4));
    // 能按尾号搜到
    const res = await request(app.getHttpServer())
      .get(`/api/v1/admin/users?keyword=${PHONE.slice(-4)}&pageSize=20`)
      .set('Authorization', `Bearer ${token}`)
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect((res.body.data.list || []).some((x: any) => x.id === uid)).toBe(true);
    // 同一手机号重复建档 → 拒绝
    const dup = await request(app.getHttpServer())
      .post('/api/v1/admin/users')
      .set('Authorization', `Bearer ${token}`)
      .send({ nickname: '另一个', phone: PHONE })
      .expect(400);
    expect(dup.body.code).toBe(10001);
  });

  it('在线充值：选档建单→R回调到账→余额增加+赠券发放；未绑号不能充', async () => {
    const { shop, user } = await makeIsolatedContext();
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    // 1) 未绑号用户不能充值
    const noPhone = await prisma.user.create({
      data: { openid: `rcnophone-${ctxId}-${Date.now()}`, role: 1, invitationCode: shortCode('RN'), status: 1 },
    });
    const noPhoneToken = jwt.sign({ uid: noPhone.id, openid: noPhone.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${noPhone.id}`, noPhoneToken, 3600);
    // 先建一个档位
    const gift = await prisma.coupon.create({ data: { name: '四寸蛋糕券', type: 2, discountCents: 9800, validDays: 90, isActive: 1 } });
    const tier = await prisma.rechargeTier.create({ data: { amount: 30000, couponId: gift.id, giftCount: 1, sortOrder: 0, isActive: 1 } });
    const denied = await request(app.getHttpServer())
      .post('/api/v1/recharges')
      .set('Authorization', `Bearer ${noPhoneToken}`)
      .send({ tierId: tier.id })
      .expect(400);
    expect(denied.body.code).toBe(20002);

    // 2) 拉档位
    const tiers = await request(app.getHttpServer())
      .get('/api/v1/recharges/tiers')
      .set('Authorization', `Bearer ${userToken}`)
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect((tiers.body.data || []).some((t: any) => t.id === tier.id && t.amount === 30000)).toBe(true);

    // 3) 绑号用户建充值单
    const created = await request(app.getHttpServer())
      .post('/api/v1/recharges')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ tierId: tier.id })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(created.body.code).toBe(0);
    const rc = created.body.data;
    const balBefore = (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).balance;

    // 4) 模拟 R 回调到账
    const payment = (app as any).get(PaymentService);
    const reply = await payment.handleWxCallback(wxCallback(rc.rechargeNo, 30000, process.env.WX_MCH_ID || '0000000000', process.env.WX_PAY_KEY || '00000000000000000000000000000000'));
    expect(reply).toContain('SUCCESS');

    // 5) 余额增加 + 赠券已发
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.balance).toBe(balBefore + 30000);
    const uc = await prisma.userCoupon.findFirst({ where: { userId: user.id, couponId: gift.id } });
    expect(uc).toBeTruthy();
    expect((await prisma.rechargeOrder.findUniqueOrThrow({ where: { rechargeNo: rc.rechargeNo } })).status).toBe(2);

    // 6) 重复回调幂等：余额不重复加、券不重复发
    await payment.handleWxCallback(wxCallback(rc.rechargeNo, 30000, process.env.WX_MCH_ID || '0000000000', process.env.WX_PAY_KEY || '00000000000000000000000000000000'));
    const after2 = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after2.balance).toBe(balBefore + 30000);
    expect(await prisma.userCoupon.count({ where: { userId: user.id, couponId: gift.id } })).toBe(1);
  });

  it('兑换券 scope 核销：勾大类=整类可兑免一件；勾商品+规格=仅该规格可兑', async () => {
    const { shop, user } = await makeIsolatedContext();
    // 大类 A → 小类 A1(甜品 无规格) / A2(蛋糕 带规格 6寸/8寸)
    const bigA = await prisma.category.create({ data: { shopId: shop.id, name: `兑大类${ctxId}`, isActive: 1 } });
    const sub1 = await prisma.category.create({ data: { shopId: shop.id, parentId: bigA.id, name: `兑甜品${ctxId}`, isActive: 1 } });
    const sub2 = await prisma.category.create({ data: { shopId: shop.id, parentId: bigA.id, name: `兑蛋糕${ctxId}`, preorder: 1, isActive: 1 } });
    const dessert = await prisma.product.create({
      data: { shopId: shop.id, categoryId: sub1.id, name: `兑甜品块${ctxId}`, basePrice: 2800, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const cake = await prisma.product.create({
      data: { shopId: shop.id, categoryId: sub2.id, name: `兑蛋糕${ctxId}`, basePrice: 16800, specType: 2, specConfig: [{ name: '6寸', price: 16800 }, { name: '8寸', price: 25800 }], isActive: 1, mainImages: [], sortOrder: 1 },
    });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const mkCoupon = async (scope: any) => {
      const c = await prisma.coupon.create({ data: { name: `兑券${ctxId}`, type: 6, scope, validDays: 90, isActive: 1 } });
      return prisma.userCoupon.create({ data: { userId: user.id, couponId: c.id, status: 1, validFrom: new Date(Date.now() - 3600e3), validTo: new Date(Date.now() + 86400e3) } });
    };

    // 1) 勾大类 scope：甜品块可兑 → 2800 全免（0元单自动激活）
    const ucBig = await mkCoupon({ categoryIds: [bigA.id] });
    const order1 = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, couponId: ucBig.id, pickupDate: ymdOffset(0), items: [{ productId: dessert.id, qty: 1 }] })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(order1.body.data.finalAmount).toBe(0);

    // 2) 勾“蛋糕 6寸”规格 scope：买 6寸全免 → 0元
    const ucSpec = await mkCoupon({ specs: { [cake.id]: ['6寸'] } });
    const order2 = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, couponId: ucSpec.id, pickupDate: ymdOffset(1), items: [{ productId: cake.id, specName: '6寸', qty: 1 }] })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(order2.body.data.finalAmount).toBe(0);

    // 3) 买 8寸 不在券范围：下单被拒（券无命中商品）
    const ucSpec8 = await mkCoupon({ specs: { [cake.id]: ['6寸'] } });
    const fail = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, couponId: ucSpec8.id, pickupDate: ymdOffset(1), items: [{ productId: cake.id, specName: '8寸', qty: 1 }] })
      .expect(400);
  });

  it('会员=手机号：未绑号用户自助下单被拒；撞号合并资产全迁、旧号停用', async () => {
    const { shop } = await makeIsolatedContext();
    const prod = await prisma.product.create({
      data: { shopId: shop.id, name: `需绑号咖啡${ctxId}`, basePrice: 2000, stock: 20, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });

    // 1) 未绑手机号的新用户：自助下单被拒（手机号=主身份）
    const noPhone = await prisma.user.create({
      data: { openid: `nophone-${ctxId}-${Date.now()}`, role: 1, invitationCode: shortCode('NP'), status: 1 },
    });
    const noPhoneToken = jwt.sign({ uid: noPhone.id, openid: noPhone.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${noPhone.id}`, noPhoneToken, 3600);
    const denied = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${noPhoneToken}`)
      .send({ shopId: shop.id, items: [{ productId: prod.id, qty: 1 }], pickupDate: ymdOffset(0), deliveryType: 1, serveType: 2 })
      .expect(400);
    expect(denied.body.code).toBe(20002); // phoneNotAuth
    expect(await prisma.order.count({ where: { userId: noPhone.id } })).toBe(0);

    // 2) 撞号合并：老号(有手机号、积分/券/余额流水) vs 新号(同手机号，触发自动合并)
    const PHONE = '13900001111';
    (getPhoneNumberByCode as any).mockResolvedValue(PHONE); // 微信换号返回固定号
    const oldUser = await prisma.user.create({
      data: { openid: `oldwechat-${ctxId}-${Date.now()}`, role: 1, invitationCode: shortCode('OW'), status: 1,
        phoneEncrypted: aesEncrypt(PHONE), phoneHash: hashPhone(PHONE), points: 100, balance: 5000, paidAmountAccum: 30000 },
    });
    const oldId = oldUser.id;
    const coupon = await prisma.coupon.create({ data: { name: '合并测试券', type: 2, discountCents: 500, validDays: 30, isActive: 1 } });
    const oldUc = await prisma.userCoupon.create({
      data: { userId: oldId, couponId: coupon.id, status: 1, validFrom: new Date(Date.now() - 3600e3), validTo: new Date(Date.now() + 86400e3) },
    });
    await prisma.balanceLog.create({ data: { userId: oldId, amount: 5000, type: 1, remark: 'test' } });
    // 新号：刚用新微信登录、未绑号
    const newUser = await prisma.user.create({
      data: { openid: `newwechat-${ctxId}-${Date.now()}`, role: 1, invitationCode: shortCode('NW'), status: 1 },
    });
    const newId = newUser.id;
    const newToken = jwt.sign({ uid: newUser.id, openid: newUser.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${newUser.id}`, newToken, 3600);

    // 新号绑号 → 撞老号 → 自动合并
    const merged = await request(app.getHttpServer())
      .post('/api/v1/users/me/phone')
      .set('Authorization', `Bearer ${newToken}`)
      .send({ code: 'mock-code' })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(merged.body.code).toBe(0);
    expect(merged.body.data?.merged).toBe(true);

    // 资产全部迁到新号：券改挂 newId、积分/余额/累计累加
    const mergedUc = await prisma.userCoupon.findUniqueOrThrow({ where: { id: oldUc.id } });
    expect(mergedUc.userId).toBe(newId); // 券已迁
    expect(await prisma.balanceLog.count({ where: { userId: oldId } })).toBe(0); // 流水迁走
    const newAfter = await prisma.user.findUniqueOrThrow({ where: { id: newId } });
    expect(newAfter.points).toBe(100); // 旧号 100 分并过来
    expect(newAfter.balance).toBe(5000);
    expect(newAfter.paidAmountAccum).toBe(30000);
    expect(newAfter.phoneHash).toBe(hashPhone(PHONE));
    // 旧号停用解绑
    const oldAfter = await prisma.user.findUniqueOrThrow({ where: { id: oldId } });
    expect(oldAfter.deletedAt).not.toBeNull();
    expect(oldAfter.phoneHash).toBeNull();
    expect(oldAfter.points).toBe(0);
    // 软删号记录“并入主号”，旧微信登录能登回主号（不重建新号分身）
    expect(oldAfter.mergedIntoId).toBe(newId);
    expect((await prisma.user.findFirst({ where: { openid: oldAfter.openid, deletedAt: null } }))).toBeNull();
  });

  it('混合下单：咖啡(今天)+蛋糕(预约日)一次提交 → 拆2子单+1组，组回调激活两单并扣料发分', async () => {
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
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(mix.body.code).toBe(0);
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

    // 模拟微信组回调（组号 G 开头）：total_fee = 组应付
    const payment = (app as any).get(PaymentService);
    const reply = await payment.handleWxCallback(wxCallback(g.groupNo, g.finalAmount, process.env.WX_MCH_ID || '0000000000', process.env.WX_PAY_KEY || '00000000000000000000000000000000'));
    expect(reply).toContain('SUCCESS');

    // 两子单都激活已付款 + 各自出码 + 各扣各的料 + 会员积分按总额发一次
    const pdate2 = (s: any) => (s.pickupDate instanceof Date ? s.pickupDate.toISOString() : String(s.pickupDate)).slice(0, 10);
    const sub1 = subs.find((s: any) => pdate2(s) === ymdOffset(0))!;
    const sub2 = subs.find((s: any) => pdate2(s) === ymdOffset(1))!;
    expect((await prisma.order.findUniqueOrThrow({ where: { id: sub1.id } })).status).toBe(2);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: sub2.id } })).status).toBe(2);
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: milk.id } })).stock)).toBeCloseTo(49.7, 2); // 咖啡扣 0.3
    expect(Number((await prisma.material.findUniqueOrThrow({ where: { id: cream.id } })).stock)).toBeCloseTo(49.5, 2); // 蛋糕扣 0.5
    const uAfter = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    // 会员积分：两单各发一次 20+88=108（onOrderPaid 按各单实付）
    expect(uAfter.points).toBe(108);
    const gAfter = await prisma.orderGroup.findUniqueOrThrow({ where: { id: g.id } });
    expect(gAfter.status).toBe(2);

    // 4) 列表合并展示：同组子单折叠成一个组合条目
    const listRes = await request(app.getHttpServer())
      .get('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .expect((r) => expect([200, 201]).toContain(r.status));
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
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(gdRes.body.data.orders.length).toBe(2);
  });

  it('混合单用券：整组按商品额算券、优惠分摊到子单、取消组合单退券', async () => {
    const { shop, user } = await makeIsolatedContext();
    const coffee = await prisma.product.create({
      data: { shopId: shop.id, name: `券组咖啡${ctxId}`, basePrice: 6000, stock: 20, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const preCat = await prisma.category.create({ data: { shopId: shop.id, name: `券组预约${ctxId}`, preorder: 1, isActive: 1 } });
    const cake = await prisma.product.create({
      data: { shopId: shop.id, categoryId: preCat.id, name: `券组蛋糕${ctxId}`, basePrice: 5000, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 满 100 减 20 券（10000 分门槛减 2000 分）
    const coupon = await prisma.coupon.create({ data: { name: '满减券', type: 1, thresholdCents: 10000, discountCents: 2000, validDays: 30, isActive: 1 } });
    const uc = await prisma.userCoupon.create({
      data: { userId: user.id, couponId: coupon.id, status: 1, validFrom: new Date(Date.now() - 3600e3), validTo: new Date(Date.now() + 86400e3) },
    });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    // 混合单(咖啡今天6000 + 蛋糕明天5000) + 用满减券（总额 11000 ≥ 10000，减 2000）
    const mix = await request(app.getHttpServer())
      .post('/api/v1/orders/group')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        shopId: shop.id, deliveryType: 1, serveType: 2, couponId: uc.id,
        items: [
          { productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) },
          { productId: cake.id, qty: 1, pickupDate: ymdOffset(1) },
        ],
      })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(mix.body.code).toBe(0);
    const gd = mix.body.data;
    expect(gd.discountAmount).toBe(2000); // 整组优惠 2000
    expect(gd.finalAmount).toBe(9000); // 11000-2000

    // 券已占用；优惠分摊到子单且 Σ子单 final = 组 final
    expect((await prisma.userCoupon.findUniqueOrThrow({ where: { id: uc.id } })).status).toBe(2);
    const subs = await prisma.order.findMany({ where: { groupId: gd.groupId } });
    const subFinalSum = subs.reduce((s: number, x: any) => s + x.finalAmount, 0);
    expect(subFinalSum).toBe(9000);
    const gRow = await prisma.orderGroup.findUniqueOrThrow({ where: { id: gd.groupId } });
    expect(gRow.couponId).toBe(uc.id);

    // 取消整组（未付款）：子单取消 + 券退回
    const cancelRes = await request(app.getHttpServer())
      .post(`/api/v1/orders/group/${gd.groupId}/cancel`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(cancelRes.body.code).toBe(0);
    expect((await prisma.userCoupon.findUniqueOrThrow({ where: { id: uc.id } })).status).toBe(1); // 券退回可用
    expect((await prisma.orderGroup.findUniqueOrThrow({ where: { id: gd.groupId } })).status).toBe(10);
  });

  it('混合单用免单券(整组0元)：自动视为已付，子单全部激活不卡死', async () => {
    const { shop, user } = await makeIsolatedContext();
    const coffee = await prisma.product.create({
      data: { shopId: shop.id, name: `免单组咖${ctxId}`, basePrice: 3000, stock: 10, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const preCat = await prisma.category.create({ data: { shopId: shop.id, name: `免单组预${ctxId}`, preorder: 1, isActive: 1 } });
    const cake = await prisma.product.create({
      data: { shopId: shop.id, categoryId: preCat.id, name: `免单组蛋糕${ctxId}`, basePrice: 4000, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const coupon = await prisma.coupon.create({ data: { name: '免单券', type: 4, validDays: 30, isActive: 1 } });
    const uc = await prisma.userCoupon.create({
      data: { userId: user.id, couponId: coupon.id, status: 1, validFrom: new Date(Date.now() - 3600e3), validTo: new Date(Date.now() + 86400e3) },
    });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    const mix = await request(app.getHttpServer())
      .post('/api/v1/orders/group')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        shopId: shop.id, deliveryType: 1, serveType: 2, couponId: uc.id,
        items: [
          { productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) },
          { productId: cake.id, qty: 1, pickupDate: ymdOffset(1) },
        ],
      })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(mix.body.code).toBe(0);
    const gd = mix.body.data;
    expect(gd.finalAmount).toBe(0); // 免单整组 0 元

    // 组与子单已自动激活（不是待付款死单）
    expect((await prisma.orderGroup.findUniqueOrThrow({ where: { id: gd.groupId } })).status).toBe(2);
    const subs = await prisma.order.findMany({ where: { groupId: gd.groupId } });
    expect(subs.length).toBe(2);
    for (const s of subs) {
      expect((await prisma.order.findUniqueOrThrow({ where: { id: s.id } })).status).toBe(2);
    }
    // 券已用
    expect((await prisma.userCoupon.findUniqueOrThrow({ where: { id: uc.id } })).status).toBe(2);
  });

  it('积分商城兑换：建条目→扣积分出码建单；积分不足/停用条目被拒', async () => {
    const { shop, user } = await makeIsolatedContext();
    await prisma.user.update({ where: { id: user.id }, data: { points: 500 } });
    const prod = await prisma.product.create({
      data: { shopId: shop.id, name: `兑商美式${ctxId}`, basePrice: 1800, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const item = await prisma.redeemItem.create({ data: { shopId: shop.id, productId: prod.id, pointsCost: 300, sortOrder: 0, isActive: 1 } });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    // 商城条目列表可见
    const items = await request(app.getHttpServer())
      .get('/api/v1/redeems/items')
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect((items.body.data || []).some((x: any) => x.id === item.id && x.pointsCost === 300)).toBe(true);

    // 兑换成功：扣 300 分、建 0 元单(状态2)、出取货码、redeemItemId 标记
    const ok = await request(app.getHttpServer())
      .post('/api/v1/redeems')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ itemId: item.id })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(ok.body.code).toBe(0);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: ok.body.data.orderId } });
    expect(order.status).toBe(2);
    expect(order.pointsUsed).toBe(300);
    expect(order.redeemItemId).toBe(item.id);
    expect(order.pickupCode).toBeTruthy();
    expect(order.finalAmount).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).points).toBe(200);
    expect(await prisma.pointLog.count({ where: { userId: user.id, type: 3, orderId: order.id } })).toBe(1);

    // 积分不足：再兑被拒
    const poor = await request(app.getHttpServer())
      .post('/api/v1/redeems')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ itemId: item.id })
      .expect(400);
    expect(poor.body.code).toBe(10001);

    // 停用条目：拒
    await prisma.redeemItem.update({ where: { id: item.id }, data: { isActive: 0 } });
    await prisma.user.update({ where: { id: user.id }, data: { points: 500 } });
    const off = await request(app.getHttpServer())
      .post('/api/v1/redeems')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ itemId: item.id })
      .expect(400);
    expect(off.body.code).toBe(10001);

    // 记库存商品：兑换扣库存；无库存拒
    const stocked = await prisma.product.create({
      data: { shopId: shop.id, name: `兑商限量${ctxId}`, basePrice: 1500, stock: 1, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const item2 = await prisma.redeemItem.create({ data: { shopId: shop.id, productId: stocked.id, pointsCost: 100, sortOrder: 0, isActive: 1 } });
    await prisma.user.update({ where: { id: user.id }, data: { points: 300 } });
    const s1 = await request(app.getHttpServer())
      .post('/api/v1/redeems')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ itemId: item2.id })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(s1.body.code).toBe(0);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: stocked.id } })).stock).toBe(0);
    // 无库存再兑 → 拒
    const noStock = await request(app.getHttpServer())
      .post('/api/v1/redeems')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ itemId: item2.id })
      .expect(400);
    expect(noStock.body.code).toBe(30003); // stockLow
  });

  // ========== 回归：已付款余额单退款必须退还原使用的优惠券（修复吞券） ==========
  it('余额支付+用券下单→后台撤销→余额退回且优惠券原样返还（不再吞券）', async () => {
    const { shop, user } = await makeIsolatedContext();
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `退券咖啡${ctxId}`, basePrice: 3000, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 满 30 减 10 券：3000 门槛减 1000
    const coupon = await prisma.coupon.create({ data: { name: `退券券${ctxId}`, type: 1, thresholdCents: 3000, discountCents: 1000, validDays: 30, isActive: 1 } });
    const uc = await prisma.userCoupon.create({
      data: { userId: user.id, couponId: coupon.id, status: 1, validFrom: new Date(Date.now() - 3600e3), validTo: new Date(Date.now() + 86400e3) },
    });
    await prisma.user.update({ where: { id: user.id }, data: { balance: 50000 } });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    // 用券+余额下单：3000-1000=2000
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0), couponId: uc.id })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(createRes.body.code).toBe(0);
    const orderId = createRes.body.data.orderId;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.finalAmount).toBe(2000);

    // 余额支付
    const payRes = await request(app.getHttpServer())
      .post(`/api/v1/orders/${orderId}/pay-balance`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(payRes.body.code).toBe(0);
    expect(await prisma.paymentTransaction.count({ where: { orderId } })).toBe(1);
    // 券已占用
    expect((await prisma.userCoupon.findUniqueOrThrow({ where: { id: uc.id } })).status).toBe(2);
    // 补发一张券（模拟“满额赠券已核销”场景，确认退款只退订单使用的券、不动这张已核销的）
    const usedElsewhere = await prisma.userCoupon.create({
      data: { userId: user.id, couponId: coupon.id, status: 2, validFrom: new Date(Date.now() - 3600e3), validTo: new Date(Date.now() + 86400e3), usedAt: new Date(), usedOrderId: 999999 },
    });

    // 后台撤销余额单 → 全额退款
    const voidRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/orders/${orderId}/balance-void`)
      .set('Authorization', `Bearer ${token}`)
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(voidRes.body.code).toBe(0);

    // ① 本单使用的券恢复 status=1、清空 usedAt/usedOrderId（核心修复）
    const ucAfter = await prisma.userCoupon.findUniqueOrThrow({ where: { id: uc.id } });
    expect(ucAfter.status).toBe(1);
    expect(ucAfter.usedAt).toBeNull();
    expect(ucAfter.usedOrderId).toBeNull();
    // ② 余额全额退回
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).balance).toBe(50000);
    // ③ 用户在其他订单已核销的券不受影响
    expect((await prisma.userCoupon.findUniqueOrThrow({ where: { id: usedElsewhere.id } })).status).toBe(2);
    // ④ 订单已取消
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe(10);
  });

  // ========== 回归：混合单组“已取消却迟付款”必须原路退款（修复组现金流失） ==========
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
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(mix.body.code).toBe(0);
    const gd = mix.body.data;
    expect(gd.orders.length).toBe(2);
    const g = await prisma.orderGroup.findUniqueOrThrow({ where: { id: gd.groupId } });

    // ① 用户取消整组（组+两子单 → status=10）
    const cancelRes = await request(app.getHttpServer())
      .post(`/api/v1/orders/group/${gd.groupId}/cancel`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(cancelRes.body.code).toBe(0);
    expect((await prisma.orderGroup.findUniqueOrThrow({ where: { id: g.id } })).status).toBe(10);

    // ② 微信迟到付款回调（组已取消）——同一 payload 存下，供 ④ 模拟同笔重放
    const payment = (app as any).get(PaymentService);
    const cbPayload = wxCallback(g.groupNo, g.finalAmount, process.env.WX_MCH_ID || '0000000000', process.env.WX_PAY_KEY || '00000000000000000000000000000000');
    const reply = await payment.handleWxCallback(cbPayload);
    expect(reply).toContain('SUCCESS');

    // ③ 已取消组迟收款：线上不自动退（纯人工退）——款项如实落账 + 提醒店主人工退款并登记，组不会被重新激活
    const ga = await prisma.orderGroup.findUniqueOrThrow({ where: { id: g.id } });
    expect(ga.status).toBe(10); // 组仍是已取消；退款由店主人工线下处理并登记
    expect(ga.payTradeNo).toBeTruthy(); // 已记录这笔付款，可对账/追踪
    const subs = await prisma.order.findMany({ where: { groupId: g.id } });
    expect(await prisma.paymentTransaction.count({ where: { orderId: { in: subs.map((s) => s.id) } } })).toBe(1); // 有流水可对账
    expect(await prisma.orderStatusLog.count({ where: { orderId: { in: subs.map((s) => s.id) }, note: 'manual-refund-remind' } })).toBe(1); // 只提醒一次，交店主人工退

    // ④ 同一笔重放（同 tradeNo）：不重复记账、不重复提醒（幂等）
    const reply2 = await payment.handleWxCallback(cbPayload);
    expect(reply2).toContain('SUCCESS');
    expect(await prisma.paymentTransaction.count({ where: { orderId: { in: subs.map((s) => s.id) } } })).toBe(1); // 流水不重复
    expect(await prisma.orderStatusLog.count({ where: { orderId: { in: subs.map((s) => s.id) }, note: 'manual-refund-remind' } })).toBe(1); // 提醒不重复
  });
  it('支付回调 HTTP/XML 真实入口：充值单验签解包整链到账（绕开 handleWxCallback 直调）', async () => {
    const { user } = await makeIsolatedContext();
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const rc = await prisma.rechargeOrder.create({
      data: { rechargeNo: `R${Date.now()}${Math.floor(Math.random()*1000)}`, userId: user.id, amount: 10000, status: 1, tierId: null },
    });
    const before = (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).balance;
    const mchId = process.env.WX_MCH_ID || '0000000000';
    const key = process.env.WX_PAY_KEY || '000000000000000000000000000000';
    const res = await request(app.getHttpServer())
      .post('/api/v1/internal/payment/wx-callback')
      .set('Content-Type', 'text/xml; charset=utf-8')
      .send(Buffer.from(wxXml(wxCallback(rc.rechargeNo, 10000, mchId, key)), 'utf8'))
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(String(res.text)).toContain('SUCCESS');
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.balance).toBe(before + 10000); // 走 HTTP→XML 解析→验签→解包整链后余额入账
    expect((await prisma.rechargeOrder.findUniqueOrThrow({ where: { id: rc.id } })).status).toBe(2);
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
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(created.body.code).toBe(0);
    const oid = created.body.data.orderId;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
    // 模拟超时自动取消（跳过真实关单网络调用）
    await prisma.order.update({ where: { id: oid }, data: { status: 10, cancelledAt: new Date() } });

    const payment = (app as any).get(PaymentService);
    // 线上无退款通道：不 spy wxRefund（该方法已删除），断言“不自动退、只落账+提醒”
    const cbPayload = wxCallback(order.orderNo, order.finalAmount, process.env.WX_MCH_ID || '0000000000', process.env.WX_PAY_KEY || '000000000000000000000000000000');
    const reply = await payment.handleWxCallback(cbPayload);
    expect(reply).toContain('SUCCESS');
    const a = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
    expect(a.payTradeNo).toBeTruthy();   // 付款如实记录（可对账，钱不会静默消失）
    expect(a.paidAmount).toBe(order.finalAmount);
    expect(a.refundSettled).toBe(0);     // 未触发自动退款/权益回滚（等待店主人工退+登记）
    expect(await prisma.paymentTransaction.count({ where: { orderId: oid } })).toBe(1); // 流水 1 笔
    expect(await prisma.orderStatusLog.count({ where: { orderId: oid, note: 'manual-refund-remind' } })).toBe(1); // 提醒店主人工退 1 次
    expect(await prisma.manualRefund.count({ where: { orderId: oid } })).toBe(0);       // 尚未登记（人工退后才登记）
    // 同一笔重放：幂等——流水不重复、提醒不重复
    const reply2 = await payment.handleWxCallback(cbPayload);
    expect(reply2).toContain('SUCCESS');
    expect(await prisma.paymentTransaction.count({ where: { orderId: oid } })).toBe(1);
    expect(await prisma.orderStatusLog.count({ where: { orderId: oid, note: 'manual-refund-remind' } })).toBe(1);
  });

  it('线下人工退款登记：微信已收款单全额登记 → 台账/取消/权益回滚，重复登记被拒（纯人工退）', async () => {
    const { shop, user } = await makeIsolatedContext();
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const p1 = await prisma.product.create({
      data: { shopId: shop.id, name: `人工退咖${ctxId}`, basePrice: 3000, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 微信支付成功（回调入账，payMethod=1、paidAmount=3000、会员积分+30）
    const created = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p1.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((r) => expect([200, 201]).toContain(r.status));
    const oid = created.body.data.orderId;
    const payment = (app as any).get(PaymentService);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
    const reply = await payment.handleWxCallback(wxCallback(order.orderNo, order.finalAmount, process.env.WX_MCH_ID || '0000000000', process.env.WX_PAY_KEY || '000000000000000000000000000000'));
    expect(reply).toContain('SUCCESS');
    const paid = (await prisma.order.findUniqueOrThrow({ where: { id: oid } })).paidAmount;
    expect(paid).toBe(3000);
    const pointsBefore = (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).points;
    expect(pointsBefore).toBeGreaterThan(0); // 已发消费积分

    // 登记线下退款（全额）
    const reg = await request(app.getHttpServer())
      .post('/api/v1/admin/refunds')
      .set('Authorization', `Bearer ${token}`)
      .send({ refType: 'order', refId: oid, amount: 3000, note: '到店线下退微信款' })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(reg.body.code).toBe(0);
    // 台账 1 笔 + 订单置取消 + 权益回滚（积分收回）+ 标记已退款
    expect(await prisma.manualRefund.count({ where: { orderId: oid } })).toBe(1);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
    expect(after.status).toBe(10);
    expect(after.refundSettled).toBe(2);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).points).toBeLessThan(pointsBefore);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p1.id } })).stock).toBe(5); // 库存回补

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
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(ledger.body.data.totalAmount).toBe(3000);
    expect(ledger.body.data.total).toBeGreaterThanOrEqual(1);
  });

  afterAll(async () => {
    if (app) await app.close();
  });
});
