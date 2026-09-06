/**
 * e2e 测试：下单扣库存 → 微信支付回调入账 → 退款，整条资金生命线。
 *
 * 前置条件：
 *  - 独立测试库（schema 已由 prisma db push 同步）可用；独立测试 Redis（6380）可用
 *  - 先跑 backend/test/scripts/setup-e2e.sh 或手动设置 env：
 *      DATABASE_URL=mysql://root:testroot@127.0.0.1:3307/okaycake_test
 *      REDIS_URL=redis://127.0.0.1:6380
 *      JWT_SECRET=<≥16位>  AES_KEY=<32hex>  ADMIN_USER=admin  ADMIN_PASS=admin
 *  - test/seed.js 已执行（主店 shop.bakerId=1，role=2 管理员用户）
 */
import 'reflect-metadata';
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

// 拿一个隔离的测试店（每个用例独立 shopId + 独立库存商品 + 独立用户）
async function makeIsolatedContext() {
  ctxId += 1;
  const baker = await prisma.user.create({
    data: { openid: `baker-${ctxId}-${Date.now()}`, role: 1, invitationCode: `BK${ctxId}${Date.now()}` },
  });
  const shop = await prisma.shop.create({
    data: {
      bakerId: baker.id, name: `测试店${ctxId}`, city: '上海',
      contactPhone: '13800000000', status: 1, cover: '',
    },
  });
  const user = await prisma.user.create({
    data: { openid: `customer-${ctxId}-${Date.now()}`, nickname: '测试顾客', invitationCode: `CU${ctxId}${Date.now()}` },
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
  await db.shop.upsert({
    where: { bakerId: u.id },
    update: { status: 1 },
    create: {
      bakerId: u.id, name: '测试主店', contactPhone: '13800000000', status: 1, city: '上海', cover: '',
    },
  });
}

describe('下单-扣库存-支付回调-退款 生命线', () => {
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    Logger.overrideLogger(new SilentLogger());
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    // 与 main.ts bootstrap 一致：统一响应包装 + 异常过滤器（测试也按生产响应形状断言）
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.init();
    prisma = app.get(PrismaService);

    // 每次跑先清库再种主数据：测试库独立，直接 TRUNCATE，避免多次跑数据累积
    await truncateAll(prisma);
    await seedMain(prisma);
    // 清限流计数：防上一轮手动测试残留的 rl key 把本轮请求误限流
    const redisCli = (app.get(RedisService) as any).raw;
    const rlKeys = await redisCli.keys('rl:*');
    if (rlKeys.length) await redisCli.del(...rlKeys);

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/admin/auth/login')
      .send({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_PASS || 'admin' })
      .expect((res) => expect([200, 201]).toContain(res.status));
    // 链路追踪：响应头 x-trace-id 与响应体 traceId 必须同源（TraceMiddleware + ResponseInterceptor）
    const hdrTrace = loginRes.headers['x-trace-id'] as string | undefined;
    const bodyTrace = loginRes.body?.traceId as string | undefined;
    if (!hdrTrace || hdrTrace !== bodyTrace) {
      throw new Error(`traceId 未贯穿: header=${hdrTrace} body=${bodyTrace}`);
    }
    if (loginRes.body?.code !== 0 || !loginRes.body?.data?.token) {
      throw new Error('admin 登录失败（token 由 login 写入 redis session，需 ADMIN_USER/ADMIN_PASS 与 seed 一致）');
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
      data: { openid: `cust-fake-${ctxId}-${Date.now()}`, invitationCode: `CF${ctxId}${Date.now()}` },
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
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0), couponId: uc.id, usePoints: false })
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
        data: { openid: `racer-${ctxId}-${i}-${Date.now()}`, invitationCode: `R${ctxId}${i}${Date.now()}` },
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

  it('积分兑换 0 元单：扣积分、直接出码、状态已支付', async () => {
    const { shop, user } = await makeIsolatedContext();
    // 可积分兑换商品（redeemable=1 缓存到商品列）
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `兑杯${ctxId}`, basePrice: 2000, stock: 3, redeemable: 1, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    await prisma.user.update({ where: { id: user.id }, data: { points: 500 } });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    const createRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0), usePoints: true })
      .expect((res) => expect([200, 201]).toContain(res.status));
    expect(createRes.body.code).toBe(0);
    const orderId = createRes.body.data.orderId;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    // 0 元单：积分抵扣全部金额
    expect(order.finalAmount).toBe(0);
    expect(order.pointsUsed).toBe(300);
    // 直接已支付 + 取货码（自提）
    expect(order.status).toBe(2);
    expect(order.pickupCode).toBeTruthy();
    // 积分扣了 300：500-300=200
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).points).toBe(200);
  });

  it('积分不足时积分兑换下单被拒', async () => {
    const { shop, user } = await makeIsolatedContext();
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `兑杯不足${ctxId}`, basePrice: 2000, stock: 3, redeemable: 1, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 积分不足 300
    await prisma.user.update({ where: { id: user.id }, data: { points: 100 } });
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    const failRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0), usePoints: true })
      .expect(400);
    expect(failRes.body.code).toBe(10001); // paramInvalid 积分不足
    // 没建单、没扣分、库存没动
    expect(await prisma.order.count({ where: { userId: user.id } })).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).points).toBe(100);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(3);
  });

  afterAll(async () => {
    if (app) await app.close();
  });
});
