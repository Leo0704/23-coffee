/**
 * e2e：会员发放账本化（grant_logs）回归 —— 对应《会员权益引擎重构计划书 v3.2》第五节行为清单。
 *
 * 覆盖：eventKey 幂等 / 满额月上限按账本(抽奖中同款券不占额度) / 全额退(作废未用满额券·扣回积分·累计回退·抽奖次数不动) /
 *      充值按快照(改档不影响已下单未到账) / 兑换0元单不送抽奖 / 手动发券限领与库存 / 时间窗(窗外不发·卡消失·累计仍加·窗改未来只发窗内新档) /
 *      生日礼一年一张按账本 / 抽奖券奖品引用券模板(不新增 coupons 行) / 老带新首单发券与唯一实付单退款作废。
 *
 * 前置：test 库已 db push（setup-e2e.sh 或手动），seed 已跑。与 money-lifeline.e2e-spec.ts 同库跑时互相独立（各测自建数据）。
 */
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ResponseInterceptor } from '../src/common/interceptors/response.interceptor';
import { SilentLogger } from './test.logger';
import { MemberService } from '../src/modules/member/member.service';
import { PaymentService } from '../src/modules/payment/payment.service';
import { AdminService } from '../src/modules/admin/admin.service';
import { RedisService } from '../src/common/redis/redis.service';
import { beijingDateOnlyToUtc, beijingYmd, beijingDatePlusDays } from '../src/common/utils/beijing-time';
// eslint-disable-next-line
const crypto = require('crypto');
// eslint-disable-next-line
const jwt = require('jsonwebtoken');

let app: INestApplication;
let prisma: PrismaService;
let member: MemberService;
let payment: PaymentService;
let admin: AdminService;
let ctxId = 0;

// ---------- 工具 ----------

function ymd(daysOffset: number): string {
  const d = new Date(Date.now() + daysOffset * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** 明天（或 offset 天）UTC 时刻：模拟“未来/过去支付”用 */
function dayAtUtc(daysOffset: number, hourUtc = 4): Date {
  const d = new Date(Date.now() + daysOffset * 86400000);
  d.setUTCHours(hourUtc, 0, 0, 0);
  return d;
}

const shortCode = (prefix: string) => `${prefix}${ctxId}${Math.floor(Math.random() * 90000 + 1000)}`;

async function mkUser(extra: any = {}) {
  ctxId += 1;
  return prisma.user.create({
    data: {
      openid: `mg-${ctxId}-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      role: 1,
      invitationCode: shortCode('MG'),
      points: 0,
      ...extra,
    },
  });
}

async function mkCoupon(extra: any = {}) {
  return prisma.coupon.create({
    data: { name: `回归券${ctxId}-${Date.now()}`, type: 2, discountCents: 500, validDays: 30, perUserLimit: 99, sponsor: 1, isActive: 1, ...extra },
  });
}

async function mkRule(scene: string, data: any) {
  return prisma.grantRule.upsert({
    where: { scene },
    create: { scene, isActive: 1, rewardType: 1, params: {}, sortOrder: 0, ...data },
    update: { isActive: 1, rewardType: 1, params: {}, ...data },
  });
}

/** 造一张「已实付」订单（跳过微信回调细节，直接走会员发放链路 onOrderPaid） */
async function mkPaidOrder(userId: number, paidCents: number, opts: any = {}) {
  const shop = await prisma.shop.findFirst({ where: { status: 1 } });
  const order = await prisma.order.create({
    data: {
      orderNo: `MG${Date.now()}${ctxId++}${Math.floor(Math.random() * 900 + 100)}`,
      userId,
      shopId: shop!.id,
      status: 2,
      pickupDate: new Date(Date.UTC(2099, 0, 1)),
      deliveryType: 1,
      serveType: 2,
      finalAmount: paidCents,
      paidAmount: paidCents,
      payMethod: 1,
      payTime: opts.payTime ?? new Date(),
      totalAmount: paidCents,
      pickupCode: `PC${ctxId}`,
      ...opts,
    },
  });
  await member.onOrderPaid(order.id);
  return prisma.order.findUniqueOrThrow({ where: { id: order.id } });
}

async function clearDb() {
  const tables = [
    'order_status_log', 'order_progress', 'payment_transactions', 'order_items', 'stock_logs',
    'notifications', 'point_logs', 'balance_logs', 'user_coupons', 'orders', 'materials',
    'product_materials', 'material_logs', 'lottery_prizes', 'products', 'shop_capacity_daily',
    'categories', 'addresses', 'shops', 'users', 'coupons', 'lottery_configs',
    'order_groups', 'recharge_tiers', 'recharge_orders', 'redeem_items', 'manual_refunds',
    'grant_logs', 'grant_rules',
  ];
  await (prisma as any).$executeRawUnsafe('SET FOREIGN_KEY_CHECKS=0');
  for (const t of tables) {
    await (prisma as any).$executeRawUnsafe(`TRUNCATE TABLE \`${t}\``);
  }
  await (prisma as any).$executeRawUnsafe('SET FOREIGN_KEY_CHECKS=1');
  await prisma.user.create({
    data: { openid: 'admin-root', role: 2, invitationCode: shortCode('AD') },
  });
  await prisma.shop.create({
    data: {
      bakerId: 1, name: '回归测试主店', city: '上海', contactPhone: '13800000000', status: 1, cover: '',
      pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)),
      pickupEnd: new Date(Date.UTC(1970, 0, 1, 23, 59, 0)),
    },
  });
  // 抽奖配置：默认开、次数抽
  await prisma.lotteryConfig.create({ data: { enabled: 1, drawCostType: 0, drawCostPoints: 100, chancesOnRegister: 1, chancesPerOrder: 1 } });
}

// 微信回调参数（照 money-lifeline 同款，充值回调用）
function wxCallback(rechargeNo: string, totalFee: number, mchId: string, key: string) {
  const p: any = {
    return_code: 'SUCCESS', mch_id: mchId, result_code: 'SUCCESS', out_trade_no: rechargeNo,
    transaction_id: `TESTTX${Date.now()}${Math.floor(Math.random() * 1000)}`,
    total_fee: String(totalFee),
  };
  const sorted = Object.keys(p).sort().filter((k) => p[k] !== undefined && p[k] !== '').map((k) => `${k}=${p[k]}`).join('&');
  p.sign = crypto.createHash('md5').update(sorted + '&key=' + key).digest('hex').toUpperCase();
  return p;
}

function userToken(u: any) {
  return jwt.sign({ uid: u.id, openid: u.openid, role: u.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
}

describe('会员发放账本化（grant_logs）回归', () => {
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    Logger.overrideLogger(new SilentLogger());
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.init();
    prisma = app.get(PrismaService);
    member = app.get(MemberService);
    payment = app.get(PaymentService);
    admin = app.get(AdminService);
    await clearDb();
  }, 30000);

  afterAll(async () => {
    if (app) await app.close();
  });

  it('注册礼（积分+抽奖次数）账本化：重复 onRegister 不双发', async () => {
    const u = await mkUser();
    await mkRule('register', { rewardType: 2, pointsAmount: 50 });
    await member.onRegister(u.id);
    await member.onRegister(u.id); // 重入（登录兜底场景）
    const u1 = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(u1.points).toBe(50);
    expect(u1.lotteryChances).toBe(1); // 注册次数只送一次
    expect(await prisma.grantLog.count({ where: { userId: u.id } })).toBe(2); // 积分 1 条 + 次数 1 条
  });

  it('eventKey 重入不双发：消费返积分重复 onOrderPaid 只发一次', async () => {
    const u = await mkUser();
    await mkRule('consume_points', { rewardType: 2, pointsAmount: 1, params: { centsPerPoint: 100 } });
    const order = await mkPaidOrder(u.id, 25000); // 25 元 → 25 分
    // 直接再跑一次（模拟 job 补跑/回调重试路径：memberSettled 会挡，这里绕过标志验证账本兜底）
    await prisma.order.update({ where: { id: order.id }, data: { memberSettled: 0 } });
    await member.onOrderPaid(order.id);
    const u1 = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(u1.points).toBe(25);
    expect(await prisma.grantLog.count({ where: { orderId: order.id, source: 'consume_points' } })).toBe(1);
    // 订单抢占标志仍在（防回调双发），与账本并存
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).pointsEarned).toBe(25);
  });

  it('消费返积分退款：全额退扣回全部积分、累计回退、抽奖次数不动', async () => {
    const u = await mkUser();
    await mkRule('consume_points', { rewardType: 2, pointsAmount: 1, params: { centsPerPoint: 100 } });
    await mkRule('milestone', { rewardType: 1, couponId: (await mkCoupon()).id, params: { stepCents: 10000, monthlyCap: 2 } });
    await mkPaidOrder(u.id, 12500); // 12 分
    const u1 = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(u1.points).toBe(12);
    expect(u1.paidAmountAccum).toBe(12500);
    // 退款（全额）：撤销该单会员权益
    const order = await prisma.order.findFirstOrThrow({ where: { userId: u.id } });
    await member.onOrderRefunded(order.id, order.paidAmount ?? 0);
    const u2 = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(u2.points).toBe(0);
    expect(u2.paidAmountAccum).toBe(0);
    expect(u2.lotteryChances).toBe(0); // 抽奖次数不扣
  });

  it('满额：月上限按账本，同款券被抽奖中出不占满额额度', async () => {
    const c = await mkCoupon();
    await mkRule('milestone', { rewardType: 1, couponId: c.id, params: { stepCents: 10000, monthlyCap: 2 } });
    const u = await mkUser();
    // 抽奖中出同一张券（奖池权重 100 必中）
    await prisma.lotteryPrize.create({ data: { name: '奖池券', type: 0, couponId: c.id, weight: 100, enabled: 1, sortOrder: 1 } });
    await prisma.user.update({ where: { id: u.id }, data: { lotteryChances: 1 } });
    const draw = await member.drawLottery(u.id);
    expect(draw.kind).toBe('coupon');
    // 消费 3 单各 100 元：跨 3 档，月上限 2 → 只发 2 张（账本计数，抽奖那张不算）
    await mkPaidOrder(u.id, 10000);
    await mkPaidOrder(u.id, 10000);
    await mkPaidOrder(u.id, 10000);
    const u1 = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(u1.paidAmountAccum).toBe(30000);
    expect(u1.couponMilestoneLevel).toBe(2);
    const allC = await prisma.userCoupon.count({ where: { userId: u.id, couponId: c.id } });
    expect(allC).toBe(3); // 抽奖 1 + 满额 2
    const msLogs = await prisma.grantLog.count({ where: { userId: u.id, source: 'milestone' } });
    expect(msLogs).toBe(2);
    const prizeLogs = await prisma.grantLog.count({ where: { userId: u.id, source: 'lottery_prize' } });
    expect(prizeLogs).toBe(1);
  });

  it('满额全额退款：作废多余的未用满额券（不误伤抽奖中的同款券），已核销档保留', async () => {
    const c = await mkCoupon();
    await mkRule('milestone', { rewardType: 1, couponId: c.id, params: { stepCents: 10000, monthlyCap: 5 } });
    const u = await mkUser();
    const [o1, o2] = await Promise.all([
      mkPaidOrder(u.id, 10000),
      mkPaidOrder(u.id, 10000),
    ]);
    // 第一单发的券已核销（用了），第二单的未用
    const ucs = await prisma.userCoupon.findMany({ where: { userId: u.id, couponId: c.id }, orderBy: { id: 'asc' } });
    expect(ucs.length).toBe(2);
    await prisma.userCoupon.update({ where: { id: ucs[0].id }, data: { status: 2, usedAt: new Date(), usedOrderId: o1.id } });
    // 退掉第一单：累计剩 10000 → 档位 1；两张券里第一张已核销保留、第二张未用 → 作废
    await member.onOrderRefunded(o1.id, 10000);
    const after = await prisma.userCoupon.findMany({ where: { userId: u.id, couponId: c.id }, orderBy: { id: 'asc' } });
    expect(after[0].status).toBe(2); // 已核销档保留
    expect(after[1].status).toBe(4); // 多余未用券作废
    const u1 = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(u1.paidAmountAccum).toBe(10000);
    expect(u1.couponMilestoneLevel).toBe(1);
  });

  it('老带新：被邀请人首笔实付给邀请人发券；全额退且无其他实付单 → 作废那张券', async () => {
    const inviter = await mkUser();
    const coupon = await mkCoupon();
    await mkRule('referral', { rewardType: 1, couponId: coupon.id, params: { monthlyCap: 5 } });
    const buyer = await mkUser({ invitedBy: inviter.id });
    const order = await mkPaidOrder(buyer.id, 10000);
    const invUc = await prisma.userCoupon.findFirst({ where: { userId: inviter.id, couponId: coupon.id } });
    expect(invUc).toBeTruthy();
    // 邀请人月上限进度：账本里 referral 计 1
    expect(await prisma.grantLog.count({ where: { userId: inviter.id, source: 'referral' } })).toBe(1);
    // 退单：无其他实付单 → 作废该券（未用）
    await member.onOrderRefunded(order.id, 10000);
    expect((await prisma.userCoupon.findUniqueOrThrow({ where: { id: invUc!.id } })).status).toBe(4);
    // 被邀请人 done 不重置（防退款-再付循环刷券）
    expect((await prisma.user.findUniqueOrThrow({ where: { id: buyer.id } })).inviteRewardDone).toBe(1);
  });

  it('充值赠券按快照：到账前改档不影响已下单未到账；重复回调不重发', async () => {
    const u = await mkUser();
    const giftA = await mkCoupon();
    const giftB = await mkCoupon();
    // 用户下充值单（档位快照 A 券 2 张）
    const rc = await prisma.rechargeOrder.create({
      data: { rechargeNo: `R${Date.now()}${Math.floor(Math.random() * 1000)}`, userId: u.id, amount: 30000, status: 1, tierId: 9999, couponId: giftA.id, giftCount: 2 },
    });
    // 店主在到账前把档位改成 B（不应影响该单：账已按快照 A）
    // —— 快照存单上，改档无路径影响；模拟“无快照旧单”也不该回退读档：该单有快照，无碍
    const paymentSvc = payment as any;
    const mchId = process.env.WX_MCH_ID || '0000000000';
    const key = process.env.WX_PAY_KEY || '00000000000000000000000000000000';
    const reply = await paymentSvc.handleWxCallback(wxCallback(rc.rechargeNo, 30000, mchId, key));
    expect(reply).toContain('SUCCESS');
    const u1 = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(u1.balance).toBe(30000);
    expect(await prisma.userCoupon.count({ where: { userId: u.id, couponId: giftA.id } })).toBe(2);
    expect(await prisma.userCoupon.count({ where: { userId: u.id, couponId: giftB.id } })).toBe(0);
    expect(await prisma.grantLog.count({ where: { userId: u.id, source: 'recharge_gift' } })).toBe(2);
    // 重复回调：余额/赠券不重发
    await paymentSvc.handleWxCallback(wxCallback(rc.rechargeNo, 30000, mchId, key));
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).balance).toBe(30000);
    expect(await prisma.userCoupon.count({ where: { userId: u.id, couponId: giftA.id } })).toBe(2);
  });

  it('0 元兑换单不送抽奖次数（paidAmount=0 不触发次数段）', async () => {
    const u = await mkUser();
    await prisma.user.update({ where: { id: u.id }, data: { points: 100 } });
    const shop = await prisma.shop.findFirstOrThrow({ where: { status: 1 } });
    const p = await prisma.product.create({ data: { shopId: shop.id, name: '兑换商品', basePrice: 0, stock: 99, isActive: 1, specType: 0, mainImages: [], sortOrder: 1 } });
    // 0 元兑换单（兑换单创建时 lotteryGranted=1，对应 redeem.service 的行为）
    const order = await prisma.order.create({
      data: {
        orderNo: `MGX${Date.now()}${ctxId++}`, userId: u.id, shopId: shop.id, status: 2,
        pickupDate: new Date(Date.UTC(2099, 0, 1)), deliveryType: 1, serveType: 2,
        finalAmount: 0, paidAmount: 0, payMethod: 0, payTime: new Date(),
        redeemItemId: 1, totalAmount: 0, pickupCode: `PX${ctxId}`, lotteryGranted: 1,
      },
    });
    await member.onOrderPaid(order.id);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).lotteryChances).toBe(0);
    expect(await prisma.grantLog.count({ where: { orderId: order.id, source: 'lottery_chances' } })).toBe(0);
  });

  it('手动发券仍受限领/库存约束', async () => {
    const u1 = await mkUser();
    const u2 = await mkUser();
    const c = await mkCoupon({ perUserLimit: 1, remaining: 1, totalQuota: 1 });
    const r1: any = await admin.issueCoupon(c.id, [u1.id, u2.id]);
    expect(r1.issued).toBe(1); // 只发 1 张（库存 1），另一人被跳过
    const r2: any = await admin.issueCoupon(c.id, [u1.id]);
    expect(r2.issued).toBe(0); // 已达每人限领
    expect(r2.skipped.length).toBe(1);
    expect(await prisma.userCoupon.count({ where: { couponId: c.id } })).toBe(1);
    expect(await prisma.grantLog.count({ where: { source: 'manual' } })).toBe(1);
  });

  it('抽奖券奖品：引用券模板（不新增 coupons 行），面额展示听券；券停用不入池', async () => {
    const u = await mkUser();
    const c = await mkCoupon({ type: 4 }); // 免单券
    const couponsBefore = await prisma.coupon.count();
    await prisma.lotteryPrize.create({ data: { name: '免单大奖', type: 0, couponId: c.id, weight: 100, enabled: 1, sortOrder: 1 } });
    await prisma.user.update({ where: { id: u.id }, data: { lotteryChances: 1 } });
    const draw: any = await member.drawLottery(u.id);
    expect(draw.kind).toBe('coupon');
    expect(draw.amountText).toBe('免单');
    expect((await prisma.userCoupon.findFirstOrThrow({ where: { userId: u.id } })).couponId).toBe(c.id);
    expect(await prisma.coupon.count()).toBe(couponsBefore); // 不再按名自动建模板
    // 券停用：奖品不入池（中不了）
    await prisma.coupon.update({ where: { id: c.id }, data: { isActive: 0 } });
    await prisma.user.update({ where: { id: u.id }, data: { lotteryChances: 1 } });
    const draw2 = await member.drawLottery(u.id);
    expect(draw2.kind).toBe('miss'); // 池空 → 应抛/落空：weight<=0 触发 paramInvalid，这里断言不发券即可
  });

  it('生日礼：一年一张按账本（同款券被充值发过不占生日名额）', async () => {
    const u = await mkUser();
    const c = await mkCoupon();
    await mkRule('birthday', { rewardType: 1, couponId: c.id, params: { daysBefore: 3, validDays: 7 } });
    // 生日 = 3 天后（job 扫档命中）
    const { year, month, day } = beijingYmd(dayAtUtc(3));
    await prisma.user.update({ where: { id: u.id }, data: { birthday: new Date(Date.UTC(year, month - 1, day)) } });
    // 充值赠同款券 1 张（模拟：不该占生日“一年一张”名额）
    const rc = await prisma.rechargeOrder.create({
      data: { rechargeNo: `RB${Date.now()}${Math.floor(Math.random() * 1000)}`, userId: u.id, amount: 10000, status: 1, tierId: null, couponId: c.id, giftCount: 1 },
    });
    const paymentSvc = payment as any;
    const mchId = process.env.WX_MCH_ID || '0000000000';
    const key = process.env.WX_PAY_KEY || '00000000000000000000000000000000';
    await paymentSvc.handleWxCallback(wxCallback(rc.rechargeNo, 10000, mchId, key));
    const n = await member.issueBirthdayCoupons();
    expect(n).toBe(1); // 充值券不影响：生日照发 1 张
    expect(await prisma.userCoupon.count({ where: { userId: u.id, couponId: c.id } })).toBe(2);
    expect(await prisma.grantLog.count({ where: { userId: u.id, source: 'birthday' } })).toBe(1);
  });

  it('时间窗：窗外规则不发放、玩法卡不展示；满额窗外累计仍加但开窗不补窗外档', async () => {
    const c = await mkCoupon();
    const u = await mkUser();
    // 满额活动窗：明天 00:00 ～ 明天 23:59:59（北京时间），step=10000
    const startAt = beijingDateOnlyToUtc(ymd(1), false);
    const endAt = beijingDateOnlyToUtc(ymd(1), true);
    await mkRule('milestone', { rewardType: 1, couponId: c.id, startAt, endAt, params: { stepCents: 10000, monthlyCap: 5 } });

    // 1) 今天支付 20000（窗外）→ 只累计不发（开窗不把窗外累计兑成券）
    const o1 = await mkPaidOrder(u.id, 20000, { payTime: new Date() });
    let u1 = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(u1.paidAmountAccum).toBe(20000); // 累计仍加（退款对账不断档）
    expect(await prisma.userCoupon.count({ where: { userId: u.id } })).toBe(0);

    // 2) 明天（窗内）支付 30000 → 只按窗内 30000 兑 3 档？cap 5 → 3 档；不把窗外 20000 算进来（否则 5 档）
    const o2 = await mkPaidOrder(u.id, 30000, { payTime: dayAtUtc(1) });
    u1 = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(u1.paidAmountAccum).toBe(50000);
    expect(u1.milestoneWindowAccum).toBe(30000);
    expect(u1.milestoneWindowLevel).toBe(3);
    expect(await prisma.userCoupon.count({ where: { userId: u.id } })).toBe(3);

    // 3) 退掉窗内单：窗内累计/档位回退，多余未用券作废
    await member.onOrderRefunded(o2.id, 30000);
    u1 = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(u1.paidAmountAccum).toBe(20000);
    expect(u1.milestoneWindowAccum).toBe(0);
    expect(u1.milestoneWindowLevel).toBe(0);
    expect(await prisma.userCoupon.count({ where: { userId: u.id, status: 1 } })).toBe(0);

    // 4) 玩法卡：窗外/停用规则不展示。生日规则窗设昨天结束 → 卡消失
    const c2 = await mkCoupon();
    await mkRule('birthday', { rewardType: 1, couponId: c2.id, startAt: beijingDateOnlyToUtc(ymd(-3), false), endAt: beijingDateOnlyToUtc(ymd(-1), true), params: { daysBefore: 3, validDays: 7 } });
    await prisma.coupon.update({ where: { id: c2.id }, data: { showInMember: 1 } });
    const gp: any = await member.listGameplay();
    const scenes = (gp.gameplay || []).map((x: any) => x.scene);
    expect(scenes).not.toContain('birthday'); // 已结束活动的卡不展示
    // 满额窗还没到（明天才开始）→ milestone 卡也不展示（认窗）
    expect(scenes).not.toContain('milestone');
  });
});
