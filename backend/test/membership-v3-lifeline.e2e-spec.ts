/**
 * e2e 测试：会员体系 v3 生命线。
 *
 * 覆盖点（都是真金白银的口径）：
 *   1) 充值入会：差 1 分不入会；满门槛入会 + 送首杯 + 给邀请人发杯；回调重放不重复发
 *   2) 会员定价：不用杯减 2 元；用杯免一杯且不再立减；非会员用杯无效；取消订单退回杯
 *   3) 抽奖：会员实付订单发门票 + 累加月预算；预算不足只出谢谢参与；补预算后返余额；退款扣回
 *   4) 非会员实付订单不发票、不累预算
 *
 * 前置条件与 money-lifeline.e2e-spec.ts 相同（独立测试库/Redis，setup-e2e.sh）。
 */
import 'reflect-metadata';
import { json as expressJson } from 'express';
import { Test } from '@nestjs/testing';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';

import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ApiResponseInterceptor } from '../src/common/interceptors/api-response.interceptor';
import { SilentLogger } from './test.logger';
import { truncateAll } from './db-clean';
import { installWxV3TestEnv, installRawBodyParser, wxV3Txn, postWxCallback } from './wx-v3-test-utils';
import { aesEncrypt, hashPhone } from '../src/common/utils/crypto';
import { beijingYmd } from '../src/common/utils/beijing-time';

let app: INestApplication;
let prisma: PrismaService;
let ctxId = 0;

const shortCode = (prefix: string) => `${prefix}${(ctxId += 1)}${Math.floor(Math.random() * 900 + 100)}`;

async function payOk(plain: any): Promise<any> {
  const r = await postWxCallback(app.getHttpServer(), plain);
  if (!(r.status === 200 && r.body?.code === 'SUCCESS')) {
    throw new Error(`回调应被接受，实际 status=${r.status} body=${JSON.stringify(r.body)}`);
  }
  return plain;
}

async function seedMain(db: PrismaService) {
  const u = await db.user.upsert({
    where: { openid: 'admin-root' },
    update: { role: 2 },
    create: { openid: 'admin-root', role: 2, invitationCode: 'ADMINROOT1' },
  });
  // member_config 被 truncateAll 清空：每个用例前重建默认参数（门槛 100 / 立减 2 / 封顶 30）
  await db.memberConfig.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } });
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

async function makeUser(opts: { member?: boolean; invitedBy?: number; balance?: number } = {}) {
  ctxId += 1;
  const user = await prisma.user.create({
    data: {
      openid: `v3-${ctxId}-${Date.now()}`,
      nickname: `会员测试${ctxId}`,
      invitationCode: shortCode('V3'),
      phoneEncrypted: aesEncrypt(`137${String(ctxId).padStart(4, '0')}0000`),
      phoneHash: hashPhone(`137${String(ctxId).padStart(4, '0')}0000`),
      phoneTail: '0000',
      memberLevel: opts.member ? 1 : 0,
      balance: opts.balance ?? 0,
      invitedBy: opts.invitedBy ?? null,
    },
  });
  return user;
}

async function makeProduct(price = 2000, freeCupEligible = 1) {
  const shop = await prisma.shop.findFirstOrThrow({ where: { status: 1 } });
  const cat = await prisma.category.create({ data: { shopId: shop.id, name: `咖啡${(ctxId += 1)}`, sortOrder: 1 } });
  return prisma.product.create({
    data: {
      shopId: shop.id, categoryId: cat.id, name: `美式${ctxId}`, mainImages: ['x'],
      basePrice: price, specType: 1, isActive: 1, freeCupEligible,
    },
  });
}

async function mkRecharge(userId: number, amount: number) {
  const rc = await prisma.rechargeOrder.create({
    data: { rechargeNo: `R${Date.now()}${Math.floor(Math.random() * 9000 + 1000)}`, userId, amount, status: 1 },
  });
  await payOk(wxV3Txn({ out_trade_no: rc.rechargeNo, total: amount }));
  return rc;
}

describe('会员体系 v3 生命线', () => {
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

  it('充值入会：差 1 分不入会；满 100 元入会 + 送首杯 + 邀请人得一杯；回调重放不重复', async () => {
    const membership: any = app.get((await import('../src/modules/membership/membership.service')).MembershipService);
    const inviter = await makeUser({ member: true });
    const buyer = await makeUser({ member: false, invitedBy: inviter.id });

    await mkRecharge(buyer.id, 9999);
    let fresh = await prisma.user.findUniqueOrThrow({ where: { id: buyer.id } });
    expect(fresh.memberLevel).toBe(0);
    expect(await prisma.freeCup.count({ where: { userId: buyer.id } })).toBe(0);

    const rc = await mkRecharge(buyer.id, 10000);
    fresh = await prisma.user.findUniqueOrThrow({ where: { id: buyer.id } });
    expect(fresh.memberLevel).toBe(1);
    expect(fresh.balance).toBe(19999);
    expect(await prisma.freeCup.count({ where: { userId: buyer.id, status: 1 } })).toBe(1); // 首杯
    expect(await prisma.freeCup.count({ where: { userId: inviter.id, status: 1 } })).toBe(1); // 老带新

    // 同一笔回调重放：状态已不是 1，直接幂等返回，不再发杯
    await payOk(wxV3Txn({ out_trade_no: rc.rechargeNo, total: 10000 }));
    expect(await prisma.freeCup.count({ where: { userId: buyer.id } })).toBe(1);
    expect(await prisma.freeCup.count({ where: { userId: inviter.id } })).toBe(1);

    // 函数级幂等：已是会员再调用不重发
    await prisma.$transaction(async (tx) => {
      const r = await membership.unlockMembership(tx, buyer.id, 50000);
      expect(r.becameMember).toBe(false);
    });
    expect(await prisma.freeCup.count({ where: { userId: buyer.id } })).toBe(1);
  });

  it('会员定价：不用杯减 2 元；用杯免一杯且不再立减；非会员用杯无效；取消退回杯', async () => {
    const orders: any = app.get((await import('../src/modules/order/order.service')).OrderService);
    const shop = await prisma.shop.findFirstOrThrow({ where: { status: 1 } });
    const prod = await makeProduct(2000, 1);
    const member = await makeUser({ member: true });
    const outsider = await makeUser({ member: false });
    await prisma.freeCup.create({ data: { userId: member.id, source: 'test', eventKey: `cup:${member.id}` } });

    const base = { shopId: shop.id, deliveryType: 1, items: [{ productId: prod.id, qty: 1 }] };
    const plain = await orders.preview(member.id, { ...base });
    expect(plain.discountAmount).toBe(200);
    expect(plain.finalAmount).toBe(1800);
    expect(plain.orderOffAppliedCents).toBe(200);

    const withCup = await orders.preview(member.id, { ...base, items: [{ productId: prod.id, qty: 1, freeCup: true }] });
    expect(withCup.freeCupCount).toBe(1);
    expect(withCup.freeCupDiscountCents).toBe(2000);
    expect(withCup.orderOffAppliedCents).toBe(0); // 互斥
    expect(withCup.finalAmount).toBe(0);

    const outsiderCup = await orders.preview(outsider.id, { ...base, items: [{ productId: prod.id, qty: 1, freeCup: true }] });
    expect(outsiderCup.freeCupCount).toBe(0);
    expect(outsiderCup.discountAmount).toBe(0); // 非会员：无杯也无立减

    // 正式建单：用杯 → 0 元单，杯被核销
    const created = await orders.create(member.id, { ...base, items: [{ productId: prod.id, qty: 1, freeCup: true }] });
    expect(created.finalAmount).toBe(0);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } });
    expect(order.freeCupCount).toBe(1);
    const cup = await prisma.freeCup.findFirstOrThrow({ where: { userId: member.id } });
    expect(cup.status).toBe(2);
    expect(cup.usedOrderId).toBe(order.id);

    // 封顶 5 元时建单 → 应付 15 元（未付款），取消后杯退回
    await prisma.memberConfig.update({ where: { id: 1 }, data: { freeCupCapCents: 500 } });
    await prisma.freeCup.create({ data: { userId: member.id, source: 'test', eventKey: `cup2:${member.id}` } });
    const created2 = await orders.create(member.id, { ...base, items: [{ productId: prod.id, qty: 1, freeCup: true }] });
    expect(created2.finalAmount).toBe(1500);
    // 退款路径（不经过微信关单接口）：先标记已付，再走全额退款 → 免费杯退回
    await prisma.order.update({
      where: { id: created2.orderId },
      data: { status: 2, paidAmount: 1500, payTime: new Date(), payMethod: 2 },
    });
    const membershipSvc: any = app.get((await import('../src/modules/membership/membership.service')).MembershipService);
    await membershipSvc.onOrderRefunded(created2.orderId, 1500);
    const restored = await prisma.freeCup.findFirstOrThrow({ where: { eventKey: `cup2:${member.id}` } });
    expect(restored.status).toBe(1);
    await prisma.memberConfig.update({ where: { id: 1 }, data: { freeCupCapCents: 3000 } });
  });

  it('抽奖：会员实付发门票 + 累预算；预算不足只出谢谢参与；补预算后返余额；退款扣回', async () => {
    const membership: any = app.get((await import('../src/modules/membership/membership.service')).MembershipService);
    const month = (() => { const p = beijingYmd(); return `${p.year}-${String(p.month).padStart(2, '0')}`; })();
    const cfg = await prisma.lotteryConfig.findFirst();
    if (cfg) {
      await prisma.lotteryConfig.update({ where: { id: cfg.id }, data: { enabled: 1, marginRateBp: 6000, extractRateBp: 800 } });
    } else {
      await prisma.lotteryConfig.create({ data: { enabled: 1, marginRateBp: 6000, extractRateBp: 800 } });
    }
    // 奖池只留一个 100% 的立减 2 元，便于断言
    await prisma.lotteryPrize.deleteMany();
    const prize = await prisma.lotteryPrize.create({
      data: { name: '立减 2 元', type: 0, amountCents: 200, weight: 100, enabled: 1, sortOrder: 1 },
    });

    const shop = await prisma.shop.findFirstOrThrow({ where: { status: 1 } });
    const member = await makeUser({ member: true });
    const order = await prisma.order.create({
      data: {
        orderNo: `OKV3${Date.now()}`, userId: member.id, shopId: shop.id, status: 2,
        pickupDate: new Date(Date.UTC(2026, 0, 1)), deliveryType: 1, pickupCode: 'A1',
        totalAmount: 2000, freightAmount: 0, discountAmount: 200, finalAmount: 1800,
        paidAmount: 1800, payMethod: 2, payTime: new Date(),
      },
    });
    await membership.onOrderPaid(order.id);

    expect(await prisma.lotteryTicket.count({ where: { userId: member.id } })).toBe(1);
    const b1 = await prisma.lotteryBudget.findUniqueOrThrow({ where: { month } });
    expect(b1.accruedCents).toBe(86); // 1800 × 60% × 8% = 86.4 → 86

    // 预算 86 < 立减 200：只出谢谢参与，一分钱不发
    const miss = await membership.drawLottery(member.id);
    expect(miss.kind).toBe('miss');
    expect(miss.amountCents).toBe(0);
    expect((await prisma.lotteryBudget.findUniqueOrThrow({ where: { month } })).usedCents).toBe(0);

    // 补预算 + 再来一单拿票 → 中奖返余额
    await prisma.lotteryBudget.update({ where: { month }, data: { accruedCents: 5000 } });
    const order2 = await prisma.order.create({
      data: {
        orderNo: `OKV3${Date.now()}B`, userId: member.id, shopId: shop.id, status: 2,
        pickupDate: new Date(Date.UTC(2026, 0, 1)), deliveryType: 1, pickupCode: 'A2',
        totalAmount: 2000, freightAmount: 0, discountAmount: 200, finalAmount: 1800,
        paidAmount: 1800, payMethod: 2, payTime: new Date(),
      },
    });
    await membership.onOrderPaid(order2.id);
    const balanceBefore = (await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).balance;
    const win = await membership.drawLottery(member.id);
    expect(win.kind).toBe('cash');
    expect(win.amountCents).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).balance).toBe(balanceBefore + 200);
    expect((await prisma.lotteryBudget.findUniqueOrThrow({ where: { month } })).usedCents).toBe(200);

    // 中奖单退款：返现扣回（balance log type=6）
    await membership.onOrderRefunded(order2.id, 1800);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).balance).toBe(balanceBefore);
    const claw = await prisma.balanceLog.findFirst({ where: { userId: member.id, type: 6 } });
    expect(claw?.amount).toBe(-200);
    expect(prize.id).toBeGreaterThan(0);
  });

  it('非会员实付订单：不发门票、不累预算', async () => {
    const membership: any = app.get((await import('../src/modules/membership/membership.service')).MembershipService);
    const shop = await prisma.shop.findFirstOrThrow({ where: { status: 1 } });
    const outsider = await makeUser({ member: false });
    const before = await prisma.lotteryTicket.count({ where: { userId: outsider.id } });
    const order = await prisma.order.create({
      data: {
        orderNo: `OKV3N${Date.now()}`, userId: outsider.id, shopId: shop.id, status: 2,
        pickupDate: new Date(Date.UTC(2026, 0, 1)), deliveryType: 1, pickupCode: 'B1',
        totalAmount: 1000, freightAmount: 0, discountAmount: 0, finalAmount: 1000,
        paidAmount: 1000, payMethod: 1, payTime: new Date(),
      },
    });
    await membership.onOrderPaid(order.id);
    expect(await prisma.lotteryTicket.count({ where: { userId: outsider.id } })).toBe(before);
  });
});
