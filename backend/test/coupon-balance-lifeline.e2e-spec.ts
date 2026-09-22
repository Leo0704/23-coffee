/**
 * e2e 测试：会员第 3 批生命线——确认订单用券（白名单修复回归）/ 关单还券 / 退款还券 /
 *          混合单整组用券+分摊 / 组取消还券 / 余额支付（单笔+组）/ 充值回调加余额赠券。
 *
 * 前置条件与 money-lifeline.e2e-spec.ts 相同（独立测试库/Redis，setup-e2e.sh，seed.js）。
 */
import 'reflect-metadata';
import { json as expressJson } from 'express';
import { Test } from '@nestjs/testing';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';

const request: any = require('supertest');
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ApiResponseInterceptor } from '../src/common/interceptors/api-response.interceptor';
import { SilentLogger } from './test.logger';
import { truncateAll } from './db-clean';
import {
  installWxV3TestEnv,
  installRawBodyParser,
  wxV3Txn,
  postWxCallback,
} from './wx-v3-test-utils';
import { RedisService } from '../src/common/redis/redis.service';

import { aesEncrypt, hashPhone } from '../src/common/utils/crypto';


const jwt = require('jsonwebtoken');
const { beijingDatePlusDays } = require('../src/common/utils/beijing-time');

let app: INestApplication;
let prisma: PrismaService;
let ctxId = 0;


/** 走生产真实入口投递一次「应成功」的微信回调（V3：真验签 + 真解密 + 真应答码）。
 *  同一个 plain 重投即为「同笔重放」（微信重试会重新签名，transaction_id 不变）。 */
async function payOk(plain: any): Promise<any> {
  const r = await postWxCallback(app.getHttpServer(), plain);
  if (!(r.status === 200 && r.body?.code === 'SUCCESS')) {
    throw new Error(`回调应被接受，实际 status=${r.status} body=${JSON.stringify(r.body)}`);
  }
  return plain;
}

function shortCode(prefix: string) {
  return `${prefix}${ctxId}${Math.floor(Math.random() * 900 + 100)}`;
}

function ymdOffset(days: number): string {
  const { year, month, day } = beijingDatePlusDays(days);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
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
  // 会员玩法种子：与 membership-lifeline 同套（truncate 清库后这里必须重种，否则返分不生效）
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

/** 建一个隔离测试上下文：店 + 两类商品（现做咖啡 20 元 / 预约蛋糕 88 元）+ 一个绑号会员 */
async function makeCtx() {
  ctxId += 1;
  const baker = await prisma.user.create({
    data: { openid: `bk-${ctxId}-${Date.now()}`, role: 1, invitationCode: shortCode('BK') },
  });
  const shop = await prisma.shop.create({
    data: {
      bakerId: baker.id, name: `券测店${ctxId}`, city: '上海', contactPhone: '138', status: 1, cover: '',
      pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)),
      pickupEnd: new Date(Date.UTC(1970, 0, 1, 23, 59, 0)),
    },
  });
  const drinkCat = await prisma.category.create({ data: { shopId: shop.id, name: `咖啡${ctxId}`, sortOrder: 1 } });
  const preCat = await prisma.category.create({ data: { shopId: shop.id, name: `蛋糕分类${ctxId}`, preorder: 1, sortOrder: 2 } });
  const coffee = await prisma.product.create({
    data: { shopId: shop.id, categoryId: drinkCat.id, name: `咖啡${ctxId}`, basePrice: 2000, stock: 50, isActive: 1, specType: 1, mainImages: [] },
  });
  const cake = await prisma.product.create({
    data: { shopId: shop.id, categoryId: preCat.id, name: `蛋糕${ctxId}`, basePrice: 8800, isActive: 1, specType: 1, mainImages: [] },
  });
  const user = await prisma.user.create({
    data: {
      openid: `cu-${ctxId}-${Date.now()}`, nickname: '券测顾客', invitationCode: shortCode('CU'),
      phoneEncrypted: aesEncrypt(`139${String(ctxId).padStart(4, '0')}0000`),
      phoneHash: hashPhone(`139${String(ctxId).padStart(4, '0')}0000`),
    },
  });
  const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '2h' });
  await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 7200);
  return { shop, coffee, cake, user, userToken };
}

/** 给会员发一张指定面额的无门槛券（type=2），返回 userCouponId */
async function grantCoupon(userId: number, discountCents: number, opts: { type?: number; thresholdCents?: number | null; validDays?: number } = {}) {
  const coupon = await prisma.coupon.create({
    data: {
      name: `测试券${ctxId}-${Date.now()}`, type: opts.type ?? 2,
      thresholdCents: opts.thresholdCents ?? null, discountCents,
      validDays: opts.validDays ?? 30, perUserLimit: 1, sponsor: 1, isActive: 1, showInMember: 1,
    },
  });
  const now = new Date();
  const uc = await prisma.userCoupon.create({
    data: { userId, couponId: coupon.id, status: 1, validFrom: now, validTo: new Date(now.getTime() + (opts.validDays ?? 30) * 86400e3) },
  });
  return uc.id;
}

describe('会员第 3 批生命线：用券 / 还券 / 余额支付 / 充值', () => {
  beforeAll(async () => {
    installWxV3TestEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    Logger.overrideLogger(new SilentLogger());
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ApiResponseInterceptor());
    installRawBodyParser(app, expressJson);
    await app.init();
    prisma = app.get(PrismaService);
    await truncateAll(prisma);
    await seedMain(prisma);
  });

  afterAll(async () => {
    await app.close();
  });

  it('单单：确认订单传 couponId → 白名单放行、金额减、券被占用（回归：DTO 白名单修复）', async () => {
    const { shop, coffee, user, userToken } = await makeCtx();
    const ucId = await grantCoupon(user.id, 500); // 5 元无门槛券
    // preview：试算必须减 500
    const pv = await request(app.getHttpServer())
      .post('/api/v1/orders/preview')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }], couponId: ucId })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(pv.body.code).toBe(200);
    expect(pv.body.data.discountAmount).toBe(500);
    expect(pv.body.data.finalAmount).toBe(2000 - 500);
    // create：落单 + 占券
    const od = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }], couponId: ucId })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(od.body.code).toBe(200);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: od.body.data.orderId } });
    expect(order.finalAmount).toBe(1500);
    expect(order.couponId).toBe(ucId);
    const uc = await prisma.userCoupon.findUniqueOrThrow({ where: { id: ucId } });
    expect(uc.status).toBe(2); // 已占用
    expect(uc.usedOrderId).toBe(order.id);
    // 清理：取消未付单（会还券）供后面用例干净跑
    const cancel = await request(app.getHttpServer())
      .post(`/api/v1/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(cancel.body.code).toBe(200);
    const ucAfter = await prisma.userCoupon.findUniqueOrThrow({ where: { id: ucId } });
    expect(ucAfter.status).toBe(1); // 关单还券：回到可用
  });

  it('单单：未达门槛的券在 preview 即被拒（金额分文不减）', async () => {
    const { shop, coffee, user, userToken } = await makeCtx();
    const ucId = await grantCoupon(user.id, 3000, { type: 1, thresholdCents: 5000 }); // 满 50 减 30
    const pv = await request(app.getHttpServer())
      .post('/api/v1/orders/preview')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }], couponId: ucId })
      .expect((r: any) => expect([200, 201, 400]).toContain(r.status));
    expect(pv.body.code).not.toBe(200); // 拒绝：未满门槛
  });

  it('余额支付单笔：扣余额+置已付+落流水+返积分；余额不足被拒', async () => {
    const { shop, coffee, user, userToken } = await makeCtx();
    // 充 20 元余额（直改库模拟充值到账）
    await prisma.user.update({ where: { id: user.id }, data: { balance: 2000 } });
    const od = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }] })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const orderId = od.body.data.orderId;
    // 余额支付
    const pay = await request(app.getHttpServer())
      .post(`/api/v1/orders/${orderId}/pay-balance`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(pay.body.code).toBe(200);
    const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(fresh.balance).toBe(0); // 20 - 20
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.status).toBe(2);
    expect(order.payMethod).toBe(2);
    const tx = await prisma.paymentTransaction.findFirst({ where: { orderId, tradeNo: { startsWith: 'BAL' } } });
    expect(tx).toBeTruthy(); // 支付流水在（对账认它）
    const bl = await prisma.balanceLog.findFirst({ where: { userId: user.id, type: 2 } });
    expect(bl).toBeTruthy(); // 余额流水在
    // 返积分：consume_points 规则默认种子 1 元=1 分 → 20 分
    await new Promise((r) => setTimeout(r, 300));
    const cp = await prisma.grantLog.findFirst({ where: { orderId, source: 'consume_points' } });
    expect(cp).toBeTruthy();
    // 余额不足：再下一单付余额被拒
    const od2 = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }] })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const pay2 = await request(app.getHttpServer())
      .post(`/api/v1/orders/${od2.body.data.orderId}/pay-balance`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r: any) => expect([200, 201, 400]).toContain(r.status));
    expect(pay2.body.code).not.toBe(200); // 余额不足
  });

  it('混合单：整组用一张券 → 组级优惠分摊、券只占一次、组应付减对；组取消还券', async () => {
    const { shop, coffee, cake, user, userToken } = await makeCtx();
    const ucId = await grantCoupon(user.id, 1000); // 10 元无门槛券
    // 咖啡今天 + 蛋糕明天 → 混合单
    const mix = await request(app.getHttpServer())
      .post('/api/v1/orders/group')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        shopId: shop.id, deliveryType: 1, serveType: 2, couponId: ucId,
        items: [
          { productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) },
          { productId: cake.id, qty: 1, pickupDate: ymdOffset(1) },
        ],
      })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(mix.body.code).toBe(200);
    const gd = mix.body.data;
    expect(gd.discountAmount).toBe(1000);
    expect(gd.finalAmount).toBe(2000 + 8800 - 1000); // 组应付 = 商品合计 - 券
    // 券只占一次，绑定第一子单
    const uc = await prisma.userCoupon.findUniqueOrThrow({ where: { id: ucId } });
    expect(uc.status).toBe(2);
    const firstSub = await prisma.order.findFirstOrThrow({ where: { groupId: gd.groupId }, orderBy: { id: 'asc' } });
    expect(uc.usedOrderId).toBe(firstSub.id);
    // 子单 final 之和 = 组 final（分摊无丢失）
    const subs = await prisma.order.findMany({ where: { groupId: gd.groupId } });
    const sum = subs.reduce((s: number, o: any) => s + o.finalAmount, 0);
    expect(sum).toBe(gd.finalAmount);
    // 组对象记录整组用的券
    const g = await prisma.orderGroup.findUniqueOrThrow({ where: { id: gd.groupId } });
    expect(g.couponId).toBe(ucId);
    // 组取消 → 券整组退回
    const cancel = await request(app.getHttpServer())
      .post(`/api/v1/orders/group/${gd.groupId}/cancel`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(cancel.body.code).toBe(200);
    const ucAfter = await prisma.userCoupon.findUniqueOrThrow({ where: { id: ucId } });
    expect(ucAfter.status).toBe(1); // 还券
    expect(ucAfter.usedOrderId).toBeNull();
  });

  it('混合单：余额支付组单（扣一次余额、组+子单全置已付）', async () => {
    const { shop, coffee, cake, user, userToken } = await makeCtx();
    await prisma.user.update({ where: { id: user.id }, data: { balance: 10800 } });
    const mix = await request(app.getHttpServer())
      .post('/api/v1/orders/group')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        shopId: shop.id, deliveryType: 1, serveType: 2,
        items: [
          { productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) },
          { productId: cake.id, qty: 1, pickupDate: ymdOffset(1) },
        ],
      })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const gd = mix.body.data;
    const pay = await request(app.getHttpServer())
      .post(`/api/v1/orders/group/${gd.groupId}/pay-balance`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(pay.body.code).toBe(200);
    const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(fresh.balance).toBe(0); // 只扣一次
    const g = await prisma.orderGroup.findUniqueOrThrow({ where: { id: gd.groupId } });
    expect(g.status).toBe(2);
    expect(g.payMethod).toBe(2);
    const subs = await prisma.order.findMany({ where: { groupId: gd.groupId } });
    expect(subs.every((s: any) => s.status === 2)).toBe(true); // 子单全激活
    const tx = await prisma.paymentTransaction.findFirst({ where: { orderId: subs[0].id, tradeNo: { startsWith: 'BAL' } } });
    expect(tx).toBeTruthy();
  });

  it('充值回调：R 单号到账 → 加余额 + 落流水 + 赠券按快照发；同 tradeNo 双回调只入一次', async () => {
    const { user } = await makeCtx();
    const tier = await prisma.rechargeTier.create({
      data: { amount: 10000, giftCount: 1, couponId: null, sortOrder: 1, isActive: 1 },
    });
    const giftCoupon = await prisma.coupon.create({
      data: { name: `充值赠券${ctxId}`, type: 2, discountCents: 800, validDays: 90, perUserLimit: 1, sponsor: 1, isActive: 1, showInMember: 1 },
    });
    // 建充值单（快照赠券）
    const rc = await prisma.rechargeOrder.create({
      data: {
        rechargeNo: `R${Date.now()}${Math.floor(Math.random() * 900 + 100)}`,
        userId: user.id, amount: tier.amount, status: 1, tierId: tier.id,
        couponId: giftCoupon.id, giftCount: 1,
      },
    });
    // 第一次回调：入账（同一明文对象留给下面的重放复用）
    const rcTxn = wxV3Txn({ out_trade_no: rc.rechargeNo, total: rc.amount });
    await payOk(rcTxn);
    const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(fresh.balance).toBe(10000);
    const bl = await prisma.balanceLog.findFirst({ where: { userId: user.id, type: 1, amount: 10000 } });
    expect(bl).toBeTruthy();
    const gift = await prisma.userCoupon.findFirst({ where: { userId: user.id, couponId: giftCoupon.id } });
    expect(gift).toBeTruthy(); // 赠券已发
    // 同 tradeNo 重放：不重复加钱/发券（V2 写法每次生成新 tradeNo，其实从未真正测到这条）
    await payOk(rcTxn);
    const fresh2 = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(fresh2.balance).toBe(10000); // 只入一次
    const gifts = await prisma.userCoupon.findMany({ where: { userId: user.id, couponId: giftCoupon.id } });
    expect(gifts.length).toBe(1);
  });

  it('退款登记：全额退款后，本单占用的券回到可用（不吞券）', async () => {
    const { shop, coffee, user, userToken } = await makeCtx();
    const ucId = await grantCoupon(user.id, 500);
    const od = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }], couponId: ucId })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const orderId = od.body.data.orderId;
    // 微信回调置已付
    const order0 = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    await payOk(wxV3Txn({ out_trade_no: order0.orderNo, total: order0.finalAmount }));
    const paidOrder = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(paidOrder.status).toBe(2);
    // 退款登记（管理员）
    const login = await request(app.getHttpServer())
      .post('/api/v1/admin/auth/login')
      .send({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_TEST_PASSWORD || 'admin' });
    const adminToken = login.body?.data?.token as string;
    expect(adminToken).toBeTruthy();
    const refund = await request(app.getHttpServer())
      .post('/api/v1/admin/refunds')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refType: 'order', refId: orderId, amount: paidOrder.finalAmount, note: '券测退款' })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(refund.body.code).toBe(200);
    const uc = await prisma.userCoupon.findUniqueOrThrow({ where: { id: ucId } });
    expect(uc.status).toBe(1); // 退款还券
    expect(uc.usedOrderId).toBeNull();
  });

  it('退款拦余额单：余额支付单登记线下退款被拒，必须走撤销余额单', async () => {
    const { shop, coffee, user, userToken } = await makeCtx();
    await prisma.user.update({ where: { id: user.id }, data: { balance: 2000 } });
    const od = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }] })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const orderId = od.body.data.orderId;
    await request(app.getHttpServer())
      .post(`/api/v1/orders/${orderId}/pay-balance`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const login = await request(app.getHttpServer())
      .post('/api/v1/admin/auth/login')
      .send({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_TEST_PASSWORD || 'admin' });
    const adminToken = login.body?.data?.token as string;
    // 登记线下退款被拒
    const denied = await request(app.getHttpServer())
      .post('/api/v1/admin/refunds')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refType: 'order', refId: orderId, amount: 2000, note: '错登' })
      .expect((r: any) => expect([200, 201, 400]).toContain(r.status));
    expect(denied.body.code).not.toBe(200);
    // 撤销余额单：余额秒退
    const voided = await request(app.getHttpServer())
      .post(`/api/v1/admin/orders/${orderId}/balance-void`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(voided.body.code).toBe(200);
    const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(fresh.balance).toBe(2000); // 20 元原路退回
    const o = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(o.status).toBe(10); // 已取消
    // 不产生线下退款台账（钱没进过现金）
    const mr = await prisma.manualRefund.findFirst({ where: { orderId } });
    expect(mr).toBeNull();
    // 回滚会员权益：本单返分被收回
    await new Promise((r) => setTimeout(r, 300));
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.points).toBe(0); // 返分 20 分被收回
  });

  it('P0-9 0 元组激活失败：不得留下「组卡住 + 子单全作废 + 券被吞且取消不掉」的僵尸态', async () => {
    const { shop, coffee, cake, user, userToken } = await makeCtx();
    // 券面额 = 商品合计（2000 + 8800）→ 组应付 0，才会走到 activateGroupAsPaid
    const ucId = await grantCoupon(user.id, 10800);
    const real = prisma.orderGroup.updateMany.bind(prisma.orderGroup);
    let sabotaged = false;
    const spy = jest.spyOn(prisma.orderGroup, 'updateMany').mockImplementation((async (args: any) => {
      // 只破坏「把组抢成已付款」那一次（order-pay.service.ts:160）
      if (!sabotaged && args?.data?.status === 2) {
        sabotaged = true;
        throw new Error('模拟组激活那一步 DB 抖动');
      }
      return real(args);
    }) as any);
    const mix = await request(app.getHttpServer())
      .post('/api/v1/orders/group')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        shopId: shop.id,
        deliveryType: 1,
        serveType: 2,
        couponId: ucId,
        items: [
          { productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) },
          { productId: cake.id, qty: 1, pickupDate: ymdOffset(1) },
        ],
      });
    spy.mockRestore();
    expect(sabotaged).toBe(true); // 确认真的命中了组激活那一步
    expect([200, 201]).toContain(mix.status); // 建组已提交 → 对外算成功（不再回滚子单）

    const g = await prisma.orderGroup.findFirstOrThrow({
      where: { userId: user.id },
      orderBy: { id: 'desc' },
      include: { orders: true },
    });
    // 关键断言 1：子单不能被作废（作废了就是僵尸态，因为组已提交不会回滚）
    expect(g.orders.length).toBe(2);
    expect(g.orders.every((o: any) => o.status === 1)).toBe(true);

    // 关键断言 2：顾客必须能自己取消，且券能退回（回归：此前会报「组合单已付款，不能取消」）
    const cancel = await request(app.getHttpServer())
      .post(`/api/v1/orders/group/${g.id}/cancel`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({});
    expect(cancel.body.code).toBe(200);
    expect((await prisma.userCoupon.findUniqueOrThrow({ where: { id: ucId } })).status).toBe(1);
  });

  it('P0-6 混合单 + 满减券：门槛按整组商品额判定（满则可用、不满则拒且不留残单）', async () => {
    const { shop, coffee, cake, user, userToken } = await makeCtx();
    const mk = (couponId: number) => ({
      shopId: shop.id,
      deliveryType: 1,
      serveType: 2,
      couponId,
      items: [
        { productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) },
        { productId: cake.id, qty: 1, pickupDate: ymdOffset(1) },
      ],
    });
    // 满 50 元减 30 元；整组商品额 20 + 88 = 108 元 ≥ 50 → 应当可用
    // （回归：预验曾固定传 goodsCents=0，导致任何有门槛的满减券在混合单上必然被拒）
    const okId = await grantCoupon(user.id, 3000, { type: 1, thresholdCents: 5000 });
    const mix = await request(app.getHttpServer())
      .post('/api/v1/orders/group')
      .set('Authorization', `Bearer ${userToken}`)
      .send(mk(okId))
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(mix.body.code).toBe(200);
    expect(mix.body.data.discountAmount).toBe(3000);
    expect(mix.body.data.finalAmount).toBe(2000 + 8800 - 3000);

    // 门槛 200 元 > 整组 108 元 → 必须被拒，且不得留下有效的半截子单
    // （回滚是把子单置为已取消 status=10，行还在库里，所以断言要排除 10）
    const noId = await grantCoupon(user.id, 3000, { type: 1, thresholdCents: 20000 });
    const liveBefore = await prisma.order.count({ where: { userId: user.id, status: { not: 10 } } });
    const bad = await request(app.getHttpServer())
      .post('/api/v1/orders/group')
      .set('Authorization', `Bearer ${userToken}`)
      .send(mk(noId));
    expect(bad.body.code).not.toBe(200);
    expect(String(bad.body.message)).toContain('门槛');
    expect(await prisma.order.count({ where: { userId: user.id, status: { not: 10 } } })).toBe(liveBefore);
  });

  it('P0-5 退款拦余额组单：余额支付的组合单登记线下退款被拒（不得虚增现金台账）', async () => {
    const { shop, coffee, cake, user, userToken } = await makeCtx();
    await prisma.user.update({ where: { id: user.id }, data: { balance: 20000 } });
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
    const groupId = mix.body.data.groupId;
    const paidRes = await request(app.getHttpServer())
      .post(`/api/v1/orders/group/${groupId}/pay-balance`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(paidRes.body.code).toBe(200);
    const gPaid = await prisma.orderGroup.findUniqueOrThrow({ where: { id: groupId } });
    expect(gPaid.status).toBe(2);
    expect(gPaid.payMethod).toBe(2); // 确实是余额支付

    const login = await request(app.getHttpServer())
      .post('/api/v1/admin/auth/login')
      .send({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_TEST_PASSWORD || 'admin' });
    const adminToken = login.body?.data?.token as string;
    // 登记线下退款必须被拒（回归：组路径曾漏了 payMethod 拦截）
    const denied = await request(app.getHttpServer())
      .post('/api/v1/admin/refunds')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refType: 'group', refId: groupId, amount: gPaid.paidAmount ?? gPaid.finalAmount, note: '错登' })
      .expect((r: any) => expect([200, 201, 400]).toContain(r.status));
    expect(denied.body.code).not.toBe(200);
    expect(String(denied.body.message)).toContain('余额');
    // 现金退款台账不得增加，组也不能被改成已取消
    expect(await prisma.manualRefund.count({ where: { groupId } })).toBe(0);
    expect((await prisma.orderGroup.findUniqueOrThrow({ where: { id: groupId } })).status).toBe(2);
  });

  it('看板与流水：充值收入进账（balance_log type=1），余额单不重复计收入', async () => {
    // 造一笔充值（今天）+ 一笔余额支付单（今天）+ 一笔微信单（今天）
    const { shop, coffee, user, userToken } = await makeCtx();
    await prisma.user.update({ where: { id: user.id }, data: { balance: 5000 } });
    // 充值 50 元（balance_log type=1）
    await prisma.$transaction([
      prisma.user.update({ where: { id: user.id }, data: { balance: { increment: 5000 } } }),
      prisma.balanceLog.create({ data: { userId: user.id, amount: 5000, type: 1, remark: '在线充值 50 元' } }),
    ]);
    // 余额单：20 元
    const od1 = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }] })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    await request(app.getHttpServer())
      .post(`/api/v1/orders/${od1.body.data.orderId}/pay-balance`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    // 微信单：20 元（模拟回调）
    const od2 = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, deliveryType: 1, serveType: 2, items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }] })
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const o2 = await prisma.order.findUniqueOrThrow({ where: { id: od2.body.data.orderId } });
    await payOk(wxV3Txn({ out_trade_no: o2.orderNo, total: o2.finalAmount }));
    // 管理员看板：今日收入 = 微信 20 + 充值 50 = 70（余额单 20 不计——钱已在充值里算过）
    const login = await request(app.getHttpServer())
      .post('/api/v1/admin/auth/login')
      .send({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_TEST_PASSWORD || 'admin' });
    const adminToken = login.body?.data?.token as string;
    const dash = await request(app.getHttpServer())
      .get('/api/v1/admin/dashboard')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    expect(dash.body.code).toBe(200);
    // 注意：套件里其它用例的今日订单也会计入，这里验证相对关系：
    // 余额单存在但收入只认「微信单+充值」，用不小于下界的方式断言（充值的 50 一定在里面）
    const rev = dash.body.data.dailyRevenue || 0;
    expect(rev).toBeGreaterThanOrEqual(2000 + 5000);
    // 台账流：充值行存在
    const lg = await request(app.getHttpServer())
      .get('/api/v1/admin/ledger?range=today')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect((r: any) => expect([200, 201]).toContain(r.status));
    const kinds = (lg.body.data.entries || []).map((e: any) => e.kind);
    expect(kinds).toContain('recharge'); // 充值行在台账里
    expect(kinds).toContain('order');
    // 余额单不在台账订单行里（不重复计收入）
    const od1Row = (lg.body.data.entries || []).find((e: any) => e.kind === 'order' && e.id === od1.body.data.orderId);
    expect(od1Row).toBeUndefined(); // 余额单不进台账
  });});
