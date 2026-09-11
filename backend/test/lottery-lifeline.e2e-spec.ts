/**
 * e2e 测试：会员第 4 批生命线——抽奖开关 / 次数抽奖 / 积分抽奖（扣分+流水）/ 积分不足拒 /
 *          积分奖品入账 / 券奖品进卡包 / 注册与消费送次数口径（0 元单/兑换单不送）。
 *
 * 前置条件与 money-lifeline.e2e-spec.ts 相同（独立测试库/Redis，setup-e2e.sh，seed.js）。
 */
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';

const request: any = require('supertest');
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ApiResponseInterceptor } from '../src/common/interceptors/api-response.interceptor';
import { SilentLogger } from './test.logger';
import { MembershipService } from '../src/modules/membership/membership.service';

import { aesEncrypt, hashPhone } from '../src/common/utils/crypto';

const jwt = require('jsonwebtoken');

let app: INestApplication;
let prisma: PrismaService;
let ctxId = 0;

function shortCode(prefix: string) {
  return `${prefix}${ctxId}${Math.floor(Math.random() * 900 + 100)}`;
}

async function truncateAll(db: PrismaService) {
  const tables = [
    'order_status_log', 'payment_transactions', 'order_items', 'stock_logs',
    'notifications', 'orders', 'materials',
    'product_materials', 'material_logs', 'products', 'shop_capacity_daily',
    'categories', 'addresses', 'shops', 'users',
    'order_groups', 'manual_refunds',
    'user_coupons', 'point_logs', 'balance_logs', 'grant_logs', 'grant_rules',
    'coupons', 'recharge_orders', 'recharge_tiers', 'redeem_items',
    'lottery_prizes', 'lottery_configs',
  ];
  await (db as any).$executeRawUnsafe('SET FOREIGN_KEY_CHECKS=0');
  for (const t of tables) {
    await (db as any).$executeRawUnsafe(`TRUNCATE TABLE \`${t}\``);
  }
  await (db as any).$executeRawUnsafe('SET FOREIGN_KEY_CHECKS=1');
}

async function seedMain(db: PrismaService) {
  const u = await db.user.upsert({
    where: { openid: 'admin-root' },
    update: { role: 2 },
    create: { openid: 'admin-root', role: 2, invitationCode: 'ADMINROOT1' },
  });
  const lateClose = new Date(Date.UTC(1970, 0, 1, 23, 59, 0));
  await db.shop.upsert({
    where: { bakerId: u.id },
    update: { status: 1, pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)), pickupEnd: lateClose },
    create: {
      bakerId: u.id, name: '测试主店', contactPhone: '13800000000', status: 1, city: '上海', cover: '',
      pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)), pickupEnd: lateClose,
    },
  });
  // 会员玩法种子：与 membership-lifeline 同套（返分规则给“消费送次数”用例用）
  await db.grantRule.upsert({
    where: { scene: 'register' },
    update: { isActive: 1, rewardType: 2, pointsAmount: 50 },
    create: { scene: 'register', isActive: 1, rewardType: 2, pointsAmount: 50, params: {} },
  });
  await db.grantRule.upsert({
    where: { scene: 'consume_points' },
    update: { isActive: 1, rewardType: 2, pointsAmount: 1, params: { centsPerPoint: 100 } },
    create: { scene: 'consume_points', isActive: 1, rewardType: 2, pointsAmount: 1, params: { centsPerPoint: 100 } },
  });
}

/** 建一个绑号会员（带 token） */
async function makeUser(opts: { points?: number; chances?: number } = {}) {
  ctxId += 1;
  const user = await prisma.user.create({
    data: {
      openid: `lt-${ctxId}-${Date.now()}`, nickname: `抽奖顾客${ctxId}`, invitationCode: shortCode('LT'),
      phoneEncrypted: aesEncrypt(`139${String(ctxId).padStart(4, '0')}0000`),
      phoneHash: hashPhone(`139${String(ctxId).padStart(4, '0')}0000`),
      points: opts.points ?? 0,
      lotteryChances: opts.chances ?? 0,
    },
  });
  const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '2h' });
  const { RedisService } = await import('../src/common/redis/redis.service');
  await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 7200);
  return { user, userToken };
}

/** 写抽奖配置（一条），返回重读后的配置 */
async function setLotteryConfig(cfg: { enabled: number; drawCostType: number; drawCostPoints: number; chancesOnRegister?: number; chancesPerOrder?: number }) {
  const existing = await prisma.lotteryConfig.findFirst();
  const data: any = {
    enabled: cfg.enabled,
    drawCostType: cfg.drawCostType,
    drawCostPoints: cfg.drawCostPoints,
    chancesOnRegister: cfg.chancesOnRegister ?? 0,
    chancesPerOrder: cfg.chancesPerOrder ?? 1,
  };
  if (existing) return prisma.lotteryConfig.update({ where: { id: existing.id }, data });
  return prisma.lotteryConfig.create({ data });
}

describe('会员第 4 批生命线：抽奖', () => {
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    Logger.overrideLogger(new SilentLogger());
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ApiResponseInterceptor());
    await app.init();
    prisma = app.get(PrismaService);
    await truncateAll(prisma);
    await seedMain(prisma);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    // 每个用例前清奖池，避免互相串；配置由各用例自己写
    await prisma.lotteryPrize.deleteMany({});
  });

  it('总开关关闭：/lottery/status 报未开启；抽一发直接被拒', async () => {
    await setLotteryConfig({ enabled: 0, drawCostType: 0, drawCostPoints: 100 });
    const { userToken } = await makeUser({ chances: 5 });
    // 公开状态接口
    const st = await request(app.getHttpServer())
      .get('/api/v1/lottery/status')
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(st.body.code).toBe(200);
    expect(st.body.data.enabled).toBe(false);
    // 抽奖被拒
    const draw = await request(app.getHttpServer())
      .post('/api/v1/users/me/lottery/draw')
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r: any) => expect([200, 201, 400]).toContain(r.status));
    expect(draw.body.code).not.toBe(200);
    expect(String(draw.body.message)).toContain('活动');
  });

  it('次数抽奖：注册送次数（开关开+chancesOnRegister>0），抽一发扣一次；机会用完被拒', async () => {
    await setLotteryConfig({ enabled: 1, drawCostType: 0, drawCostPoints: 100, chancesOnRegister: 2 });
    // 稳定中奖奖池：唯一奖品=积分 10 分，weight=100（权重和 100，配 100% 落空带=0 → 必中）
    await prisma.lotteryPrize.create({
      data: { name: '必中积分', type: 1, pointsAmount: 10, weight: 100, enabled: 1, sortOrder: 1 },
    });
    // 新注册用户走 onRegister（chancesOnRegister=2 → 送 2 次）
    const svc: any = app.get(MembershipService);
    const { user, userToken } = await makeUser({});
    await svc.onRegister(user.id);
    const u1 = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(u1.lotteryChances).toBe(2); // 注册送 2 次
    // 抽两发都中（消耗两次机会）
    for (let i = 0; i < 2; i++) {
      const r = await request(app.getHttpServer())
        .post('/api/v1/users/me/lottery/draw')
        .set('Authorization', `Bearer ${userToken}`)
        .send({})
        .expect((res: any) => expect([200, 201]).toContain(res.status));
      expect(r.body.code).toBe(200);
      expect(r.body.data.kind).toBe('points');
      expect(r.body.data.pointsAmount).toBe(10);
    }
    const u2 = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(u2.lotteryChances).toBe(0); // 2 次用完
    expect(u2.points).toBe(50 + 10 + 10); // 注册礼 50 + 两发各 10
    // 第三发：机会用完被拒
    const r3 = await request(app.getHttpServer())
      .post('/api/v1/users/me/lottery/draw')
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((res: any) => expect([200, 201, 400]).toContain(res.status));
    expect(r3.body.code).not.toBe(200);
  });

  it('积分抽奖：一发票扣积分+流水；积分不足被拒且不多扣', async () => {
    await setLotteryConfig({ enabled: 1, drawCostType: 1, drawCostPoints: 100 });
    await prisma.lotteryPrize.create({
      data: { name: '必中积分', type: 1, pointsAmount: 10, weight: 100, enabled: 1, sortOrder: 1 },
    });
    // 積分不够 100 的用户：直接被拒，一分不少扣
    const { userToken: poorToken } = await makeUser({ points: 50 });
    const poorDraw = await request(app.getHttpServer())
      .post('/api/v1/users/me/lottery/draw')
      .set('Authorization', `Bearer ${poorToken}`)
      .send({})
      .expect((res: any) => expect([200, 201, 400]).toContain(res.status));
    expect(poorDraw.body.code).not.toBe(200);
    expect(String(poorDraw.body.message)).toContain('积分不足');
    // 够分的用户：100 分抽一发 → 中 10 分 → 净扣 90
    const { user, userToken } = await makeUser({ points: 200 });
    const r = await request(app.getHttpServer())
      .post('/api/v1/users/me/lottery/draw')
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(r.body.code).toBe(200);
    const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(fresh.points).toBe(200 - 100 + 10); // 消耗 100 + 中奖 10
    // 流水两笔：一扣一加
    const logs = await prisma.pointLog.findMany({ where: { userId: user.id } });
    const cost = logs.find((l: any) => l.type === 6); // POINT_LOTTERY_COST
    const win = logs.find((l: any) => l.type === 7); // POINT_LOTTERY_WIN
    expect(cost?.amount).toBe(-100);
    expect(win?.amount).toBe(10);
  });

  it('券奖品：必中券奖池 → 发券进卡包 + 账本记 lottery_prize；落空带发谢谢参与', async () => {
    await setLotteryConfig({ enabled: 1, drawCostType: 0, drawCostPoints: 100 });
    const coupon = await prisma.coupon.create({
      data: { name: `抽奖券${ctxId}`, type: 2, discountCents: 300, validDays: 30, perUserLimit: 1, sponsor: 1, isActive: 1, showInMember: 1 },
    });
    // 奖池：券奖 weight=100，积分奖 weight=0 → 权重和 100 无落空带 → 必中券
    // （weight 语义是"中奖百分比"，启用项合计 <100 时缺口算落空。写 60 会变成 40% 落空，不是必中）
    await prisma.lotteryPrize.createMany({
      data: [
        { name: '券奖', type: 2, couponId: coupon.id, weight: 100, enabled: 1, sortOrder: 1 },
        { name: '积分奖', type: 1, pointsAmount: 10, weight: 0, enabled: 1, sortOrder: 2 },
      ],
    });
    const { user, userToken } = await makeUser({ chances: 1 });
    const r = await request(app.getHttpServer())
      .post('/api/v1/users/me/lottery/draw')
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(r.body.code).toBe(200);
    expect(r.body.data.kind).toBe('coupon');
    expect(r.body.data.couponId).toBe(coupon.id);
    // 券进卡包且可用
    const uc = await prisma.userCoupon.findFirst({ where: { userId: user.id, couponId: coupon.id } });
    expect(uc).toBeTruthy();
    expect(uc!.status).toBe(1);
    // 账本记了发奖
    const gl = await prisma.grantLog.findFirst({ where: { userId: user.id, source: 'lottery_prize' } });
    expect(gl).toBeTruthy();
    // 落空带：weight 和 60 < 100 → 40% 落空。把券奖 weight 改 0、积分奖也 0 不行（奖池需>0）——
    // 改用单独用例不在此断言，本用例只验证必中路径
  });

  it('落空带：权重和 < 100 时可抽到「谢谢参与」（weight=1 小额多次中必有 miss）', async () => {
    await setLotteryConfig({ enabled: 1, drawCostType: 1, drawCostPoints: 10 });
    // 奖池 weight 合计 1（<100）：99% 落空
    await prisma.lotteryPrize.create({
      data: { name: '小概率券', type: 1, pointsAmount: 5, weight: 1, enabled: 1, sortOrder: 1 },
    });
    const { user, userToken } = await makeUser({ points: 100 });
    let sawMiss = false;
    for (let i = 0; i < 30; i++) {
      const r = await request(app.getHttpServer())
        .post('/api/v1/users/me/lottery/draw')
        .set('Authorization', `Bearer ${userToken}`)
        .send({})
        .expect((res: any) => expect([200, 201]).toContain(res.status));
      expect(r.body.code).toBe(200);
      if (r.body.data.kind === 'miss') { sawMiss = true; break; }
      const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      if ((fresh.points ?? 0) < 10) break; // 分不够了就不硬抽
    }
    expect(sawMiss).toBe(true); // 99% 概率 30 发内必见落空
    const u = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    // 只要不扣成负数就算守住底线
    expect(u.points ?? 0).toBeGreaterThanOrEqual(0);
  });

  it('消费送次数口径：已付单送（chancesPerOrder=1）；0 元单不送', async () => {
    await setLotteryConfig({ enabled: 1, drawCostType: 0, drawCostPoints: 100, chancesPerOrder: 1 });
    const svc: any = app.get(MembershipService);
    // 建有库存商品 + 会员，直接落已付单（微信回调路径在 money-lifeline 已覆盖，这里用 service 层门铃）
    ctxId += 1;
    const baker = await prisma.user.create({ data: { openid: `ltb-${ctxId}-${Date.now()}`, role: 1, invitationCode: shortCode('LB') } });
    const shop = await prisma.shop.create({
      data: {
        bakerId: baker.id, name: `抽奖店${ctxId}`, city: '上海', contactPhone: '138', status: 1, cover: '',
        pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)), pickupEnd: new Date(Date.UTC(1970, 0, 1, 23, 59, 0)),
      },
    });
    const cat = await prisma.category.create({ data: { shopId: shop.id, name: `抽奖分类${ctxId}`, sortOrder: 1 } });
    const prod = await prisma.product.create({
      data: { shopId: shop.id, categoryId: cat.id, name: `抽奖咖啡${ctxId}`, basePrice: 2000, stock: 10, isActive: 1, specType: 1, mainImages: [] },
    });
    const { user } = await makeUser({});
    const today = new Date();
    const pickupDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    // 已付单（100 元）→ 送 1 次机会
    const paid = await prisma.order.create({
      data: {
        orderNo: `OKLT${Date.now()}${ctxId}`, userId: user.id, shopId: shop.id, status: 2,
        pickupDate, deliveryType: 1, pickupCode: '1234',
        totalAmount: 10000, freightAmount: 0, discountAmount: 0, finalAmount: 10000,
        paidAmount: 10000, payMethod: 1, payTime: new Date(),
        items: { create: [{ productId: prod.id, productSnapshot: { name: '咖啡' }, qty: 1, unitPrice: 10000, subtotal: 10000 }] },
      },
    });
    await svc.onOrderPaid(paid.id);
    const u1 = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(u1.lotteryChances).toBe(1); // 消费送 1 次
    // 0 元单（免单）→ 不送
    const free = await prisma.order.create({
      data: {
        orderNo: `OKLF${Date.now()}${ctxId}`, userId: user.id, shopId: shop.id, status: 2,
        pickupDate, deliveryType: 1, pickupCode: '5678',
        totalAmount: 10000, freightAmount: 0, discountAmount: 10000, finalAmount: 0,
        paidAmount: 0, payMethod: 0, payTime: new Date(),
        items: { create: [{ productId: prod.id, productSnapshot: { name: '咖啡' }, qty: 1, unitPrice: 10000, subtotal: 10000 }] },
      },
    });
    await svc.onOrderPaid(free.id);
    const u2 = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(u2.lotteryChances).toBe(1); // 0 元单不送，仍是 1
    // 积分兑换单（redeemItemId 非空）→ 不送
    const redeem = await prisma.order.create({
      data: {
        orderNo: `OKLR${Date.now()}${ctxId}`, userId: user.id, shopId: shop.id, status: 2,
        pickupDate, deliveryType: 1, pickupCode: '9012', redeemItemId: 999,
        totalAmount: 0, freightAmount: 0, discountAmount: 0, finalAmount: 0,
        pointsUsed: 100,
        items: { create: [{ productId: prod.id, productSnapshot: { name: '咖啡' }, qty: 1, unitPrice: 0, subtotal: 0 }] },
      },
    });
    await svc.onOrderPaid(redeem.id);
    const u3 = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(u3.lotteryChances).toBe(1); // 兑换单不送，仍是 1
  });

  // ──────── P0-1：自动发奖路径的配额/限领/奖品库存闸门 ────────
  // 修复前：grantReward 只校验 isActive，抽奖/里程碑/推荐/生日/充值赠全部能越过
  // 「限量」把券发成无限张，而后台显示的「剩余 N 张」只是 admin 手动发券那一途的假账。

  /** 抽一发，返回结果 kind（coupon/points/miss） */
  async function drawOnce(userToken: string): Promise<string> {
    const r = await request(app.getHttpServer())
      .post('/api/v1/users/me/lottery/draw')
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(r.body.code).toBe(200);
    return r.body.data.kind;
  }

  it('P0-1 券总量闸门：remaining=1 时连抽三发只发一张，后两发落空且不把 remaining 扣成负数', async () => {
    await setLotteryConfig({ enabled: 1, drawCostType: 0, drawCostPoints: 100 });
    // perUserLimit=0 表示不限领 → 本用例只考「总量配额」这一道闸门，不与限领串扰
    const coupon = await prisma.coupon.create({
      data: {
        name: `限量抽奖券${ctxId}`, type: 2, discountCents: 500, validDays: 30,
        perUserLimit: 0, totalQuota: 1, remaining: 1, sponsor: 1, isActive: 1, showInMember: 1,
      },
    });
    // 不设奖品库存（stock=null 不限量）→ 落空必须是因为券配额，不是奖品没货
    await prisma.lotteryPrize.create({
      data: { name: '限量券奖', type: 2, couponId: coupon.id, weight: 100, enabled: 1, sortOrder: 1 },
    });
    const { user, userToken } = await makeUser({ chances: 3 });

    expect(await drawOnce(userToken)).toBe('coupon'); // 第一发：配额 1 份，发出
    expect(await drawOnce(userToken)).toBe('miss'); // 第二发：配额已空 → 落空
    expect(await drawOnce(userToken)).toBe('miss'); // 第三发：仍落空（不是报错，抽奖本身合法）

    expect(await prisma.userCoupon.count({ where: { userId: user.id, couponId: coupon.id } })).toBe(1);
    expect((await prisma.coupon.findUniqueOrThrow({ where: { id: coupon.id } })).remaining).toBe(0);
    // 落空不该在账本里留发放记录（否则后台「已发 N 张」会多计）
    expect(await prisma.grantLog.count({ where: { userId: user.id, source: 'lottery_prize', rewardType: 1 } })).toBe(1);
  });

  it('P0-1 限领闸门：perUserLimit=1 时同一用户第二发不再发第二张（且不误扣总量）', async () => {
    await setLotteryConfig({ enabled: 1, drawCostType: 0, drawCostPoints: 100 });
    // totalQuota 不填 → remaining=null（不限量），只考限领这一道
    const coupon = await prisma.coupon.create({
      data: { name: `限领券${ctxId}`, type: 2, discountCents: 300, validDays: 30, perUserLimit: 1, sponsor: 1, isActive: 1, showInMember: 1 },
    });
    await prisma.lotteryPrize.create({
      data: { name: '限领券奖', type: 2, couponId: coupon.id, weight: 100, enabled: 1, sortOrder: 1 },
    });
    const { user, userToken } = await makeUser({ chances: 2 });
    expect(await drawOnce(userToken)).toBe('coupon');
    expect(await drawOnce(userToken)).toBe('miss');
    expect(await prisma.userCoupon.count({ where: { userId: user.id, couponId: coupon.id } })).toBe(1);
    // 关键：限领不通过时**不能消耗总量配额**（检查顺序反了就会漏配额）；不限量券应仍是 null
    expect((await prisma.coupon.findUniqueOrThrow({ where: { id: coupon.id } })).remaining).toBeNull();
    // 另一个用户不受该限领影响（限领是按人计的，不是全局闹死）
    const { user: u2, userToken: t2 } = await makeUser({ chances: 1 });
    expect(await drawOnce(t2)).toBe('coupon');
    expect(await prisma.userCoupon.count({ where: { userId: u2.id, couponId: coupon.id } })).toBe(1);
  });

  it('P0-1 奖品份数库存：stock=1 的奖品发完即出奖池，不超发也不扣成负数', async () => {
    await setLotteryConfig({ enabled: 1, drawCostType: 0, drawCostPoints: 100 });
    // 券本身不限量（remaining=null、perUserLimit=0）→ 只能被「奖品库存」拦住
    const coupon = await prisma.coupon.create({
      data: { name: `大奖券${ctxId}`, type: 2, discountCents: 2000, validDays: 30, perUserLimit: 0, sponsor: 1, isActive: 1, showInMember: 1 },
    });
    const prize = await prisma.lotteryPrize.create({
      data: { name: '仅此一份大奖', type: 2, couponId: coupon.id, weight: 100, stock: 1, enabled: 1, sortOrder: 1 },
    });
    const { userToken: tokenA } = await makeUser({ chances: 1 });
    expect(await drawOnce(tokenA)).toBe('coupon'); // 抢走唯一一份
    expect((await prisma.lotteryPrize.findUniqueOrThrow({ where: { id: prize.id } })).stock).toBe(0);

    // 奖池已空：后续抽奖被拒（而不是“中奖却发不出”或凭空造一张）
    const { userToken: tokenB } = await makeUser({ chances: 2 });
    const empty = await request(app.getHttpServer())
      .post('/api/v1/users/me/lottery/draw')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({});
    expect(empty.body.code).not.toBe(200);
    // 全局只发出 1 张，库存不超卖
    expect(await prisma.userCoupon.count({ where: { couponId: coupon.id } })).toBe(1);
    expect((await prisma.lotteryPrize.findUniqueOrThrow({ where: { id: prize.id } })).stock).toBe(0);
  });

  it('P0-1 回归护栏：stock=null 的奖品仍不限量（升级当天不能把存量奖池清空）', async () => {
    await setLotteryConfig({ enabled: 1, drawCostType: 0, drawCostPoints: 100 });
    const coupon = await prisma.coupon.create({
      data: { name: `不限量券${ctxId}`, type: 2, discountCents: 100, validDays: 30, perUserLimit: 0, sponsor: 1, isActive: 1, showInMember: 1 },
    });
    await prisma.lotteryPrize.create({
      data: { name: '不限量奖', type: 2, couponId: coupon.id, weight: 100, enabled: 1, sortOrder: 1 },
    });
    const { userToken } = await makeUser({ chances: 3 });
    for (let i = 0; i < 3; i += 1) expect(await drawOnce(userToken)).toBe('coupon');
    expect(await prisma.userCoupon.count({ where: { couponId: coupon.id } })).toBe(3);
  });
});
