/**
 * e2e 测试：会员体系 v3 生命线。
 *
 * 覆盖点（都是真金白银的口径）：
 *   1) 充值入会：差 1 分不入会；满门槛入会 + 送首杯 + 给邀请人发杯；回调重放不重复发
 *   2) 会员定价：每杯减 2 元（不是整单只减一次）；免费杯抵掉那杯不减、其余杯照减；非会员用杯无效
 *   3) 抽奖：会员实付订单发门票 + 累加对账参考；预算不足也按箱内签返余额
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
    expect(await prisma.freeCup.count({ where: { userId: buyer.id, status: 1 } })).toBe(2); // 首杯 + 受邀奖励杯（营销钩子：被邀请人入会额外送）
    expect(await prisma.freeCup.count({ where: { userId: inviter.id, status: 1 } })).toBe(1); // 老带新

    // 同一笔回调重放：状态已不是 1，直接幂等返回，不再发杯
    await payOk(wxV3Txn({ out_trade_no: rc.rechargeNo, total: 10000 }));
    expect(await prisma.freeCup.count({ where: { userId: buyer.id } })).toBe(2);
    expect(await prisma.freeCup.count({ where: { userId: inviter.id } })).toBe(1);

    // 函数级幂等：已是会员再调用不重发
    await prisma.$transaction(async (tx) => {
      const r = await membership.unlockMembership(tx, buyer.id, 50000);
      expect(r.becameMember).toBe(false);
    });
    expect(await prisma.freeCup.count({ where: { userId: buyer.id } })).toBe(2);
  });

  it('会员定价：每杯立减 2 元（不是整单只减一次）；免费杯抵掉那杯不减、其余照减；非会员用杯无效', async () => {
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

    // 3 杯：每杯各减 2 元 = 减 6 元（旧版整单只减 2 元——这是回归点）
    const threeCups = await orders.preview(member.id, { ...base, items: [{ productId: prod.id, qty: 3 }] });
    expect(threeCups.totalAmount).toBe(6000);
    expect(threeCups.orderOffAppliedCents).toBe(600);
    expect(threeCups.finalAmount).toBe(5400);

    const withCup = await orders.preview(member.id, { ...base, items: [{ productId: prod.id, qty: 1, freeCup: true }] });
    expect(withCup.freeCupCount).toBe(1);
    expect(withCup.freeCupDiscountCents).toBe(2000);
    expect(withCup.orderOffAppliedCents).toBe(0); // 唯一一杯被免，没有可减的杯
    expect(withCup.finalAmount).toBe(0);

    // 3 杯里 1 杯用免费杯：免掉那杯不再减，剩下 2 杯照减 4 元（不做“免了还倒贴”）
    const mixed = await orders.preview(member.id, { ...base, items: [{ productId: prod.id, qty: 3, freeCup: true }] });
    expect(mixed.freeCupCount).toBe(1);
    expect(mixed.freeCupDiscountCents).toBe(2000);
    expect(mixed.orderOffAppliedCents).toBe(400);
    expect(mixed.finalAmount).toBe(3600); // 6000 - 2000 - 400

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

    // 封顶 5 元时建单 → 应付 15 元（未付款）
    await prisma.memberConfig.update({ where: { id: 1 }, data: { freeCupCapCents: 500 } });
    await prisma.freeCup.create({ data: { userId: member.id, source: 'test', eventKey: `cup2:${member.id}` } });
    const created2 = await orders.create(member.id, { ...base, items: [{ productId: prod.id, qty: 1, freeCup: true }] });
    expect(created2.finalAmount).toBe(1500);
    // 「退款后退回免费杯」随退款功能一起下线（店主拍板：小店不做退款）。
    // 免费杯退回现在只剩「取消未付款单」这一条路径（releaseUnpaidSideEffects），
    // 由 order-cancel.service.spec.ts 钉死，这里不再造已付单。
    await prisma.memberConfig.update({ where: { id: 1 }, data: { freeCupCapCents: 3000 } });
  });

  it('抽奖：会员实付发门票；预算不足不再降级谢谢参与，仍按箱内签返余额', async () => {
    const membership: any = app.get((await import('../src/modules/membership/membership.service')).MembershipService);
    const month = (() => { const p = beijingYmd(); return `${p.year}-${String(p.month).padStart(2, '0')}`; })();
    const cfg = await prisma.lotteryConfig.findFirst();
    if (cfg) {
      await prisma.lotteryConfig.update({ where: { id: cfg.id }, data: { enabled: 1, marginRateBp: 6000, extractRateBp: 800 } });
    } else {
      await prisma.lotteryConfig.create({ data: { enabled: 1, marginRateBp: 6000, extractRateBp: 800 } });
    }
    // 箱内只装 2 张固定红包，便于断言；旧 weight/stock 不再影响开奖。
    await prisma.lotteryPrize.deleteMany();
    const prize = await prisma.lotteryPrize.create({
      data: { name: '固定红包 2 元', type: 0, amountCents: 200, boxCount: 2, weight: 0, stock: 0, enabled: 1, sortOrder: 1 },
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

    // 对账参考 86 < 红包 200：仍必中固定红包，不再变成谢谢参与。
    const balanceBefore = (await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).balance;
    const first = await membership.drawLottery(member.id);
    expect(first.kind).toBe('cash');
    expect(first.amountCents).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).balance).toBe(balanceBefore + 200);
    expect((await prisma.lotteryBudget.findUniqueOrThrow({ where: { month } })).usedCents).toBe(200);

    // 再来一单拿票：箱内第 2 张仍是固定红包，月预算只记实发、不拦截。
    const order2 = await prisma.order.create({
      data: {
        orderNo: `OKV3${Date.now()}B`, userId: member.id, shopId: shop.id, status: 2,
        pickupDate: new Date(Date.UTC(2026, 0, 1)), deliveryType: 1, pickupCode: 'A2',
        totalAmount: 2000, freightAmount: 0, discountAmount: 200, finalAmount: 1800,
        paidAmount: 1800, payMethod: 2, payTime: new Date(),
      },
    });
    await membership.onOrderPaid(order2.id);
    const balanceBefore2 = (await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).balance;
    const win = await membership.drawLottery(member.id);
    expect(win.kind).toBe('cash');
    expect(win.amountCents).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).balance).toBe(balanceBefore2 + 200);
    expect((await prisma.lotteryBudget.findUniqueOrThrow({ where: { month } })).usedCents).toBe(400);

    // 退款功能已下线（店主拍板：小店不做退款），「中奖单退款扣回返现」的断言不再保留。
    expect(prize.id).toBeGreaterThan(0);
  });

  it('洗牌盲盒：20 人并发恰好 1 免单 + 1 实物；快照隔离配置；领取防越权防重复', async () => {
    const membership: any = app.get((await import('../src/modules/membership/membership.service')).MembershipService);
    await prisma.lotteryPrize.deleteMany();
    await prisma.lotteryPrize.create({ data: { name: '随机小红包', type: 2, minCents: 88, maxCents: 288, boxCount: 13, enabled: 1, sortOrder: 1 } });
    await prisma.lotteryPrize.create({ data: { name: '手气不错', type: 2, minCents: 300, maxCents: 500, boxCount: 5, enabled: 1, sortOrder: 2 } });
    await prisma.lotteryPrize.create({ data: { name: '神秘小礼品', type: 4, giftDesc: '到店出示给咖啡师领取', boxCount: 1, enabled: 1, sortOrder: 3 } });
    await prisma.lotteryPrize.create({ data: { name: '本单免单', type: 1, capCents: 3000, boxCount: 1, enabled: 1, sortOrder: 4 } });

    // 先装好 20 签，再改线上配置：当前箱仍必须按开箱快照开奖。
    const firstBox = await membership.resetLotteryBox();
    expect(firstBox.box.totalSlots).toBe(20);
    await prisma.lotteryPrize.updateMany({ data: { boxCount: 1 } });
    await prisma.lotteryPrize.updateMany({ where: { name: '随机小红包' }, data: { name: '已改名红包' } });

    const shop = await prisma.shop.findFirstOrThrow({ where: { status: 1 } });
    const users: any[] = [];
    const stamp = Date.now();
    for (let i = 0; i < 20; i += 1) {
      const user = await makeUser({ member: true });
      const order = await prisma.order.create({
        data: {
          orderNo: `BOX${stamp}${i}`, userId: user.id, shopId: shop.id, status: 2,
          pickupDate: new Date(Date.UTC(2026, 0, 1)), deliveryType: 1, pickupCode: `B${i}`,
          totalAmount: 2500, freightAmount: 0, discountAmount: 0, finalAmount: 2500,
          paidAmount: 2500, payMethod: 1, payTime: new Date(),
        },
      });
      await prisma.lotteryTicket.create({ data: { userId: user.id, orderId: order.id } });
      users.push(user);
    }

    // 当前箱开好后，后台把奖品全部停用也不该影响这一箱：
    // 顾客端显示箱内快照、抽奖仍按签开奖、入口也不能消失。
    await prisma.lotteryPrize.updateMany({ data: { enabled: 0 } });
    const mid = await membership.getLottery(users[0].id);
    expect(mid.boxTotal).toBe(20);
    expect(mid.pool).toHaveLength(4);
    expect(mid.pool.some((p: any) => p.name === '随机小红包')).toBe(true);
    expect(mid.pool.some((p: any) => p.name === '已改名红包')).toBe(false);
    expect((await membership.getLotteryStatus()).playable).toBe(true);

    const results = await Promise.all(users.map((u) => membership.drawLottery(u.id)));
    expect(results).toHaveLength(20);
    expect(results.filter((r) => r.kind === 'gift')).toHaveLength(1);
    expect(results.filter((r) => r.kind === 'freeOrder')).toHaveLength(1);
    expect(results.filter((r) => r.kind === 'mystery')).toHaveLength(18);
    expect(results.some((r) => r.kind === 'miss' || r.name === '谢谢参与')).toBe(false);
    expect(results.some((r) => r.name === '已改名红包')).toBe(false); // 当前箱读快照，不读改后的名称
    expect(results.find((r) => r.kind === 'freeOrder').amountCents).toBe(2500);
    for (const r of results.filter((x) => x.kind === 'mystery')) {
      expect(r.amountCents >= 88 && r.amountCents <= 500).toBe(true);
    }

    const box = await prisma.lotteryBox.findFirstOrThrow({ where: { round: firstBox.box.round } });
    expect(box).toMatchObject({ totalSlots: 20, remainingSlots: 0, status: 2 });
    expect(await prisma.lotteryBoxSlot.count({ where: { boxId: box.id, status: 2 } })).toBe(20);
    expect(await prisma.lotteryBoxSlot.count({ where: { boxId: box.id, status: 1 } })).toBe(0);

    // 下一箱要用当前配置：把奖品重新启用，验证 reset 会按 boxCount=1 装 4 张
    await prisma.lotteryPrize.updateMany({ data: { enabled: 1 } });

    const giftIndex = results.findIndex((r) => r.kind === 'gift');
    const giftResult = results[giftIndex];
    const giftUser = users[giftIndex];
    expect(giftResult.amountCents).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: giftUser.id } })).balance).toBe(0);
    const giftLog = await prisma.lotteryDrawLog.findUniqueOrThrow({ where: { id: giftResult.logId } });
    expect(giftLog).toMatchObject({ giftStatus: 1, giftDesc: '到店出示给咖啡师领取', amountCents: 0 });
    expect((await membership.getLottery(giftUser.id)).pendingGifts).toHaveLength(1);
    // 礼品只能由店员在后台核销（顾客端已移除自助领取）；先确认待领列表能看到
    const adminMembership: any = app.get((await import('../src/modules/membership/membership.admin.service')).MembershipAdminService);
    const pending = await adminMembership.listLotteryGifts('1', 1, 100);
    expect(pending.list.some((g: any) => g.id === giftLog.id)).toBe(true);
    await expect(adminMembership.claimLotteryGift(giftLog.id, 1)).resolves.toMatchObject({ ok: true, giftStatus: 2 });
    await expect(adminMembership.claimLotteryGift(giftLog.id, 1)).rejects.toThrow('已经核销');
    expect((await membership.getLottery(giftUser.id)).pendingGifts).toHaveLength(0);

    // 改过的 boxCount 只作用于下一箱：四种各 1 张，共 4 抽。
    const nextBox = await membership.resetLotteryBox();
    expect(nextBox.box.totalSlots).toBe(4);
  }, 60_000);

  it('非会员新人首单：营销钩子发 1 张门票，第二笔实付不再发', async () => {
    const membership: any = app.get((await import('../src/modules/membership/membership.service')).MembershipService);
    const shop = await prisma.shop.findFirstOrThrow({ where: { status: 1 } });
    const outsider = await makeUser({ member: false });
    const before = await prisma.lotteryTicket.count({ where: { userId: outsider.id } });
    const mkPaidOrder = (suffix: number) => prisma.order.create({
      data: {
        orderNo: `OKV3N${Date.now()}${suffix}`, userId: outsider.id, shopId: shop.id, status: 2,
        pickupDate: new Date(Date.UTC(2026, 0, 1)), deliveryType: 1, pickupCode: 'B1',
        totalAmount: 1000, freightAmount: 0, discountAmount: 0, finalAmount: 1000,
        paidAmount: 1000, payMethod: 1, payTime: new Date(),
      },
    });
    // 新人首单（此前无任何实付订单）：营销钩子默认全量新人，发 1 张门票
    const first = await mkPaidOrder(1);
    await membership.onOrderPaid(first.id);
    expect(await prisma.lotteryTicket.count({ where: { userId: outsider.id } })).toBe(before + 1);
    // 第二笔实付：新人票一人一张（newcomerTicketGranted 已领 + 已有实付在先），不再发
    const second = await mkPaidOrder(2);
    await membership.onOrderPaid(second.id);
    expect(await prisma.lotteryTicket.count({ where: { userId: outsider.id } })).toBe(before + 1);
  });
});
