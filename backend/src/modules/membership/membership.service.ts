import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';
import { beijingYmd } from '../../common/utils/beijing-time';
import { MEMBER, FREE_CUP, PRIZE_TYPE, MARKETING } from './membership.constants';
import { accrueBudgetCents, prizeAmountCents } from './membership.pricing';
import {
  buildLotteryBoxSlots,
  LOTTERY_PRIZE_TYPES,
  lotteryBoxTotal,
  MAX_LOTTERY_BOX_SLOTS,
} from './membership.lottery';

const lotteryGiftView = (log: any) => ({
  id: log.id,
  logId: log.id,
  name: log.prizeName,
  prizeName: log.prizeName,
  giftDesc: log.giftDesc || '到店出示本页给咖啡师领取',
  orderId: log.orderId ?? null,
  giftStatus: log.giftStatus,
  createdAt: log.createdAt,
  claimedAt: log.claimedAt ?? null,
});

/** 箱或签被别人抢先一步：回滚本次事务，外层换下一个箱/签重试。 */
class RetryLottery extends Error {}

/**
 * 会员域（v3）：充值入会 / 免费杯 / 每杯立减 / 抽奖返余额。
 * 券与积分体系已下线：本文件不再有发券、积分、发放规则相关逻辑。
 */
@Injectable()
export class MembershipService {
  private readonly logger = new Logger('Lottery');
  constructor(private prisma: PrismaService) {}

  async getSummary(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BizError(ErrorCode.MEMBER_NOT_FOUND);
    const [cfg, cups, tickets, budget, gifts] = await Promise.all([
      this.getMemberConfig(),
      this.prisma.freeCup.count({ where: { userId, status: FREE_CUP.STATUS_UNUSED } }),
      this.prisma.lotteryTicket.count({ where: { userId, status: 1 } }),
      this.prisma.lotteryBudget.findUnique({ where: { month: this.currentBudgetMonth() } }),
      this.prisma.lotteryDrawLog.findMany({
        where: { userId, giftStatus: 1 },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);
    const level = user.memberLevel ?? 0;
    const [newcomerEligible, mk] = await Promise.all([
      this.isNewcomerLotteryEligible(user),
      this.loadMarketingConfig(),
    ]);
    return {
      memberLevel: level,
      isMember: level === 1,
      // 新人钩子：首笔实付订单送 1 次抽奖（后台「营销中心」可关）。前端据此在首页/结算页提示
      newcomerLotteryEligible: newcomerEligible,
      invited: !!user.invitedBy,
      inviteeBonusCups: mk.inviteeBonusCups,
      memberThresholdCents: cfg.threshold,
      orderOffCents: cfg.off,
      freeCupCapCents: cfg.cupCap,
      freeCups: cups,
      lotteryTickets: tickets,
      pendingGifts: gifts.map(lotteryGiftView),
      lotteryBudget: budget
        ? { month: budget.month, accruedCents: budget.accruedCents, usedCents: budget.usedCents, remainingCents: Math.max(0, budget.accruedCents - budget.usedCents) }
        : { month: this.currentBudgetMonth(), accruedCents: 0, usedCents: 0, remainingCents: 0 },
      balance: user.balance ?? 0,
      invitationCode: user.invitationCode,
    };
  }

  /** 会员参数（单行表 id=1）；读不到就用常量兜底，不能因为配置表拖死下单 */
  async getMemberConfig(): Promise<{ threshold: number; off: number; cupCap: number }> {
    const c = await this.prisma.memberConfig.findUnique({ where: { id: 1 } });
    return {
      threshold: Math.max(0, Number(c?.memberThresholdCents ?? MEMBER.MEMBER_THRESHOLD_CENTS)),
      off: Math.max(0, Number(c?.orderOffCents ?? MEMBER.ORDER_OFF_CENTS)),
      cupCap: Math.max(0, Number(c?.freeCupCapCents ?? MEMBER.FREE_CUP_CAP_CENTS)),
    };
  }

  /** 营销配置（单行表 id=1）；读不到用常量兜底，营销配置坏了不能拖死支付回调 */
  async loadMarketingConfig(): Promise<{ newcomerLotteryMode: number; inviteeBonusCups: number }> {
    try {
      const c = await this.prisma.marketingConfig.findUnique({ where: { id: 1 } });
      const mode = Number(c?.newcomerLotteryMode ?? MARKETING.DEFAULT_NEWCOMER_MODE);
      const cups = Number(c?.inviteeBonusCups ?? MARKETING.DEFAULT_INVITEE_BONUS_CUPS);
      return {
        newcomerLotteryMode: [0, 1, 2].includes(mode) ? mode : MARKETING.DEFAULT_NEWCOMER_MODE,
        inviteeBonusCups: Math.min(MARKETING.MAX_INVITEE_BONUS_CUPS, Math.max(0, Math.floor(cups) || 0)),
      };
    } catch (e: any) {
      this.logger.warn(`marketing config read failed, fallback defaults: ${e?.message || e}`);
      return { newcomerLotteryMode: MARKETING.DEFAULT_NEWCOMER_MODE, inviteeBonusCups: MARKETING.DEFAULT_INVITEE_BONUS_CUPS };
    }
  }

  /**
   * 是否还能拿「新人首单抽奖」：非会员、没领过、此前没有任何实付订单，且符合后台口径
   * （1=仅好友邀请来的新人，2=所有新人）。抽奖活动关着时也不算（避免承诺抽不了的奖）。
   * @param excludeOrder 支付回调里判断「本单之前」时排除本单及同组子单
   */
  async isNewcomerLotteryEligible(
    user: { id: number; memberLevel?: number | null; invitedBy?: number | null; newcomerTicketGranted?: number | null },
    excludeOrder?: { id: number; groupId?: number | null },
  ): Promise<boolean> {
    if ((user.memberLevel ?? 0) === 1) return false;
    if (Number(user.newcomerTicketGranted) === 1) return false;
    const [mk, lot] = await Promise.all([this.loadMarketingConfig(), this.loadLotteryConfig()]);
    if ((lot.enabled ?? 0) !== 1) return false;
    if (mk.newcomerLotteryMode === MARKETING.NEWCOMER_OFF) return false;
    if (mk.newcomerLotteryMode === MARKETING.NEWCOMER_INVITED_ONLY && !user.invitedBy) return false;
    const where: any = { userId: user.id, payTime: { not: null }, deletedAt: null };
    if (excludeOrder) {
      where.id = { not: excludeOrder.id };
      if (excludeOrder.groupId) where.OR = [{ groupId: null }, { groupId: { not: excludeOrder.groupId } }];
    }
    const paidBefore = await this.prisma.order.count({ where });
    return paidBefore === 0;
  }

  /** 可用免费杯数量 */
  async countFreeCups(userId: number): Promise<number> {
    return this.prisma.freeCup.count({ where: { userId, status: FREE_CUP.STATUS_UNUSED } });
  }

  /** 本月抽奖对账键（北京时间自然月） */
  currentBudgetMonth(t: Date = new Date()): string {
    const p = beijingYmd(t);
    return `${p.year}-${String(p.month).padStart(2, '0')}`;
  }

  async listBalanceLogs(userId: number, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 50);
    const [list, total] = await Promise.all([
      this.prisma.balanceLog.findMany({
        where: { userId },
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.balanceLog.count({ where: { userId } }),
    ]);
    return { list, total, page, pageSize };
  }

  /** 加余额（充值/抽奖返现；历史退款返还记录保留）：原子增 + 流水。传 tx 则加入调用方事务一并提交 */
  async addBalance(
    userId: number,
    amount: number,
    type: number,
    opts?: { orderId?: number | null; operatorId?: number | null; remark?: string },
    tx?: any,
  ) {
    if (!amount) return;
    const data = {
      userId,
      amount,
      type,
      orderId: opts?.orderId ?? null,
      operatorId: opts?.operatorId ?? null,
      remark: opts?.remark ?? null,
    };
    if (tx) {
      await tx.user.update({ where: { id: userId }, data: { balance: { increment: amount } } });
      await tx.balanceLog.create({ data });
      return;
    }
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { balance: { increment: amount } } }),
      this.prisma.balanceLog.create({ data }),
    ]);
  }

  /** 原子扣余额，不足则失败（防并发超扣）。传 tx 则加入调用方事务 */
  async deductBalance(
    userId: number,
    amount: number,
    type: number,
    opts?: { orderId?: number | null; operatorId?: number | null; remark?: string },
    tx?: any,
  ) {
    if (amount <= 0) return;
    const db = tx || this.prisma;
    const claimed = await db.user.updateMany({
      where: { id: userId, balance: { gte: amount } },
      data: { balance: { decrement: amount } },
    });
    if (claimed.count !== 1) throw new BizError(ErrorCode.BALANCE_INSUFFICIENT);
    await db.balanceLog.create({
      data: {
        userId,
        amount: -amount,
        type,
        orderId: opts?.orderId ?? null,
        operatorId: opts?.operatorId ?? null,
        remark: opts?.remark ?? null,
      },
    });
  }

  /**
   * 注册/登录兜底：绑定邀请关系（老带新用）。
   * v3 起注册不再送积分/券/抽奖次数，只保留「谁邀请了谁」这一条不可变关系。
   */
  async onRegister(userId: number, invitationCode?: string) {
    if (!invitationCode) return;
    const inviter = await this.prisma.user.findFirst({
      where: { invitationCode, deletedAt: null },
      select: { id: true },
    });
    if (!inviter || inviter.id === userId) return;
    await this.prisma.user.updateMany({
      where: { id: userId, invitedBy: null },
      data: { invitedBy: inviter.id },
    });
  }

  /** 会员状态（下单定价只需这个布尔值） */
  async isMember(userId: number): Promise<boolean> {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { memberLevel: true } });
    return (u?.memberLevel ?? 0) === 1;
  }

  /**
   * 支付成功副作用：会员每笔实付订单发 1 张抽奖门票，并按
   * 「实付 × 毛利率 × 提取比例」累加后台对账参考。每步幂等，可安全重试。
   */
  async onOrderPaid(orderId: number) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    // 会员抽奖只认「已付款(2)/已完成(8)」；10 是已取消，不能因为 status>=2 就误发门票/预算。
    if (!order || ![2, 8].includes(Number(order.status))) return;
    if (order.memberSettled === 1) return;

    const paidCents = order.paidAmount ?? order.finalAmount ?? 0;
    // 支付时刻口径：补跑 job 也不误判月份
    const evtAt = order.payTime ?? order.createdAt ?? new Date();

    // 会员每笔实付单送门票；非会员只有「新人首单」送一张（营销钩子，后台可关）。
    // 0 元单（全免/兑换）不送门票，也不产生预算
    if (paidCents > 0) {
      const [member, cfg] = await Promise.all([this.isMember(order.userId), this.loadLotteryConfig()]);
      let newcomer = false;
      if (!member && (cfg.enabled ?? 0) === 1) {
        const u = await this.prisma.user.findUnique({
          where: { id: order.userId },
          select: { id: true, memberLevel: true, invitedBy: true, newcomerTicketGranted: true },
        });
        newcomer = !!u && (await this.isNewcomerLotteryEligible(u, { id: order.id, groupId: (order as any).groupId ?? null }));
      }
      if ((member || newcomer) && (cfg.enabled ?? 0) === 1) {
        // 标记与发券必须同事务：旧实现先置 lotteryGranted=1 再开事务，
        // 进程在两步之间挂掉会永久丢票（job 重试也会因 memberSettled 已置 1 而跳过）。
        await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
          const lot = await tx.order.updateMany({
            where: { id: orderId, lotteryGranted: 0 },
            data: { lotteryGranted: 1 },
          });
          if (lot.count !== 1) return; // 另一个 worker 已处理
          const existing = await tx.lotteryTicket.findUnique({ where: { orderId } });
          if (existing) return;
          if (!member) {
            // 新人票一人一张：组合单多个子单并发回调时，只有抢到标记的那一单发票
            const claim = await tx.user.updateMany({
              where: { id: order.userId, newcomerTicketGranted: 0 },
              data: { newcomerTicketGranted: 1 },
            });
            if (claim.count !== 1) return;
          }
          await tx.lotteryTicket.create({ data: { userId: order.userId, orderId } });
          const add = accrueBudgetCents(
            paidCents,
            cfg.marginRateBp ?? MEMBER.LOTTERY_MARGIN_RATE_BP,
            cfg.extractRateBp ?? MEMBER.LOTTERY_EXTRACT_RATE_BP,
          );
          if (add > 0) {
            const month = this.currentBudgetMonth(evtAt);
            await tx.lotteryBudget.upsert({
              where: { month },
              create: { month, accruedCents: add },
              update: { accruedCents: { increment: add } },
            });
          }
        });
      }
    }

    await this.prisma.order.updateMany({
      where: { id: orderId, memberSettled: 0 },
      data: { memberSettled: 1 },
    });
  }

  /**
   * 成为会员：单笔充值 ≥ 门槛（默认 100 元）→ memberLevel=1，永久。
   * 充值回调事务内调用；升级 + 首杯 + 老带新同一事务，账实一致。
   * 返回 becameMember=false 表示“本来已是会员/金额不够”，不重复发奖。
   */
  async unlockMembership(
    tx: Prisma.TransactionClient,
    userId: number,
    rechargeCents: number,
  ): Promise<{ becameMember: boolean; invitedBy: number | null }> {
    if (rechargeCents <= 0) return { becameMember: false, invitedBy: null };
    const cfg = await this.getMemberConfig();
    if (rechargeCents < cfg.threshold) return { becameMember: false, invitedBy: null };
    const claimed = await tx.user.updateMany({
      where: { id: userId, memberLevel: 0 },
      data: { memberLevel: 1 },
    });
    if (claimed.count !== 1) return { becameMember: false, invitedBy: null }; // 已是会员（或并发已升）

    // 会员首杯：成为会员立刻到账，不是“首单自动免”，顾客在杯账户里看得到
    await this.grantFreeCup(tx, userId, FREE_CUP.FIRST, `first_cup:${userId}`, `充值${(rechargeCents / 100).toFixed(0)}元成为会员，送 1 杯`);

    // 老带新：新人充值成为会员即触发（不看是否下过单），邀请人本身必须是会员
    const buyer = await tx.user.findUnique({ where: { id: userId }, select: { invitedBy: true } });
    let invitedBy: number | null = null;
    if (buyer?.invitedBy) {
      const inviter = await tx.user.findUnique({ where: { id: buyer.invitedBy }, select: { memberLevel: true, status: true } });
      if (inviter && inviter.memberLevel === 1 && inviter.status === 1) {
        invitedBy = buyer.invitedBy;
        const granted = await this.grantFreeCup(
          tx,
          buyer.invitedBy,
          FREE_CUP.REFERRAL,
          `referral:u${buyer.invitedBy}:b${userId}`,
          '老带新：新会员充值入会',
        );
        if (!granted) invitedBy = null;
      }
      // 双向奖励：被邀请人入会额外得 N 杯（不看邀请人是否会员——分享卡片上承诺过「好友送你」）
      const mk = await this.loadMarketingConfig();
      for (let i = 0; i < mk.inviteeBonusCups; i += 1) {
        await this.grantFreeCup(tx, userId, FREE_CUP.INVITEE, `invitee_bonus:${userId}:${i}`, '好友邀请入会，额外送 1 杯');
      }
    }
    return { becameMember: true, invitedBy };
  }

  /** 发一张免费杯（唯一键幂等：同一事件只发一次，并发双写后者让步） */
  async grantFreeCup(
    tx: Prisma.TransactionClient,
    userId: number,
    source: string,
    eventKey: string,
    remark?: string,
  ): Promise<boolean> {
    try {
      await tx.freeCup.create({ data: { userId, source, eventKey, remark: remark ?? null } });
      return true;
    } catch (e: any) {
      if (e?.code === 'P2002') return false;
      throw e;
    }
  }

  /** 后台手动补发免费杯（走同一个幂等键，重复点不会多发） */
  async adminGrantFreeCup(userId: number, remark: string, operatorId: number) {
    const key = `manual:${userId}:${Date.now()}:${operatorId}`;
    await this.prisma.$transaction((tx) => this.grantFreeCup(tx, userId, FREE_CUP.MANUAL, key, remark));
    return { ok: true };
  }

  private async loadLotteryConfig(): Promise<any> {
    let cfg = await this.prisma.lotteryConfig.findFirst();
    if (!cfg) {
      cfg = await this.prisma.lotteryConfig.create({ data: { enabled: 0 } });
    }
    return cfg;
  }

  // 洗牌盲盒只认四种新奖品和 boxCount；旧 weight/stock 不再影响概率。
  private async loadLotteryPool(): Promise<any[]> {
    return this.prisma.lotteryPrize.findMany({
      where: {
        enabled: 1,
        type: { in: [...LOTTERY_PRIZE_TYPES] },
        boxCount: { gt: 0 },
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
  }

  /** 在已持有配置行锁的事务里按当前配置装一箱。 */
  private async createBoxInTx(tx: Prisma.TransactionClient) {
    const prizes = await tx.lotteryPrize.findMany({
      where: { enabled: 1, type: { in: [...LOTTERY_PRIZE_TYPES] }, boxCount: { gt: 0 } },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    const total = lotteryBoxTotal(prizes);
    if (total <= 0) {
      this.logger.warn('lottery box has no enabled prize slots');
      throw new BizError(ErrorCode.VALIDATION_ERROR, '奖池正在补货，晚点再来试试吧');
    }
    if (total > MAX_LOTTERY_BOX_SLOTS) {
      // 顾客不该看到后台配置错误的具体数字；详情留给日志和后台校验
      this.logger.error(`lottery box total ${total} exceeds max ${MAX_LOTTERY_BOX_SLOTS}`);
      throw new BizError(ErrorCode.VALIDATION_ERROR, '奖池正在调整，请稍后再试');
    }
    const slots = buildLotteryBoxSlots(prizes);
    const latest = await tx.lotteryBox.findFirst({ orderBy: { round: 'desc' }, select: { round: true } });
    const box = await tx.lotteryBox.create({
      data: {
        round: (latest?.round ?? 0) + 1,
        totalSlots: slots.length,
        remainingSlots: slots.length,
      },
    });
    await tx.lotteryBoxSlot.createMany({
      data: slots.map((slot) => ({ ...slot, boxId: box.id })),
    });
    return box;
  }

  /**
   * 只在「没有可抽的箱」时开箱：锁配置行串行化创建（低频），
   * 正常抽签不再锁配置行，多人可并行从同一箱占不同的签。
   */
  private async ensureLotteryBox(cfgId: number) {
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.$queryRaw`SELECT id FROM lottery_configs WHERE id = ${cfgId} FOR UPDATE`;
      const current = await tx.lotteryBox.findFirst({ where: { status: 1 }, orderBy: { id: 'desc' } });
      if (current && current.remainingSlots > 0) return current;
      if (current) await tx.lotteryBox.update({ where: { id: current.id }, data: { status: 2, remainingSlots: 0 } });
      return this.createBoxInTx(tx);
    }, { timeout: 10_000 });
  }

  /** 后台「立即换新箱」：未抽的当前箱作废，历史中奖与待领礼品不受影响。 */
  async resetLotteryBox() {
    const cfg = await this.loadLotteryConfig();
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.$queryRaw`SELECT id FROM lottery_configs WHERE id = ${cfg.id} FOR UPDATE`;
      await tx.lotteryBox.updateMany({ where: { status: 1 }, data: { status: 3, remainingSlots: 0 } });
      const box = await this.createBoxInTx(tx);
      return { ok: true, box: { round: box.round, totalSlots: box.totalSlots, remainingSlots: box.remainingSlots } };
    }, { timeout: 10_000 });
  }

  // 用户端看到的抽奖信息：活动开关 + 我的门票 + 奖池 + 待领礼品。
  async getLottery(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BizError(ErrorCode.MEMBER_NOT_FOUND);
    const [cfg, prizes, tickets, budget, gifts, box] = await Promise.all([
      this.loadLotteryConfig(),
      this.loadLotteryPool(),
      this.prisma.lotteryTicket.count({ where: { userId, status: 1 } }),
      this.prisma.lotteryBudget.findUnique({ where: { month: this.currentBudgetMonth() } }),
      this.prisma.lotteryDrawLog.findMany({
        where: { userId, giftStatus: 1 },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      this.prisma.lotteryBox.findFirst({
        where: { status: 1 },
        orderBy: { id: 'desc' },
        select: { id: true, totalSlots: true, remainingSlots: true },
      }),
    ]);
    // 当前箱一旦开好，顾客端就以箱内快照为准：后台改奖品只影响下一箱。
    // 没有箱时才回退到当前配置（还没开过箱的冷启动）。
    let poolSource: any[] = prizes;
    if (box) {
      const slots = await this.prisma.lotteryBoxSlot.findMany({
        where: { boxId: box.id },
        select: { prizeSnapshot: true },
        orderBy: { slotNo: 'asc' },
      });
      const byId = new Map<number, any>();
      for (const s of slots) {
        const snap: any = s.prizeSnapshot;
        const id = Number(snap?.id);
        if (Number.isInteger(id) && !byId.has(id)) byId.set(id, snap);
      }
      if (byId.size) poolSource = [...byId.values()];
    }
    return {
      enabled: (cfg.enabled ?? 0) === 1,
      isMember: (user.memberLevel ?? 0) === 1,
      tickets,
      boxTotal: box?.totalSlots ?? lotteryBoxTotal(prizes),
      boxRemaining: box?.remainingSlots ?? 0,
      playable: poolSource.length > 0 || (box?.remainingSlots ?? 0) > 0,
      hasFreeOrder: poolSource.some((p: any) => Number(p.type) === PRIZE_TYPE.FREE_ORDER),
      hasGift: poolSource.some((p: any) => Number(p.type) === PRIZE_TYPE.GIFT),
      pendingGifts: gifts.map(lotteryGiftView),
      budget: budget
        ? { month: budget.month, accruedCents: budget.accruedCents, usedCents: budget.usedCents, remainingCents: Math.max(0, budget.accruedCents - budget.usedCents) }
        : { month: this.currentBudgetMonth(), accruedCents: 0, usedCents: 0, remainingCents: 0 },
      pool: poolSource.map((p: any) => ({
        id: p.id,
        name: p.name,
        type: p.type,
        giftDesc: p.giftDesc,
        amountText: p.type === PRIZE_TYPE.CASH ? `${Number(p.amountCents || 0) / 100}元`
          : p.type === PRIZE_TYPE.FREE_ORDER ? `${p.capCents ? `${p.capCents / 100}元以内免单` : '本单免单'}`
            : p.type === PRIZE_TYPE.RANDOM_CASH ? `${Number(p.minCents || 0) / 100}~${Number(p.maxCents || 0) / 100}元`
              : '',
      })),
    };
  }

  /** 会员玩法卡（公开）：文案后端下发，小程序不再写死。 */
  async listGameplay() {
    const [cfg, lot, mk] = await Promise.all([this.getMemberConfig(), this.loadLotteryConfig(), this.loadMarketingConfig()]);
    const yuan = (c: number) => String(c / 100);
    const list = [
      { scene: 'member', title: '充值成为会员，第一杯免费', desc: `一次充值满 ${yuan(cfg.threshold)} 元就成为会员（永久有效），余额能直接付钱点单。` },
      { scene: 'order_off', title: `每杯便宜 ${yuan(cfg.off)} 元`, desc: '会员买饮品每杯便宜这么多；用了免费名额的那一杯不再叠加便宜，其他杯照常便宜。' },
      mk.inviteeBonusCups > 0
        ? { scene: 'referral', title: `邀好友，各得免费杯`, desc: `好友通过你的分享充值成为会员：你得 1 杯免费，好友除了入会首杯再多得 ${mk.inviteeBonusCups} 杯；不限次数、不限时间。` }
        : { scene: 'referral', title: '邀好友，你得 1 杯免费', desc: '好友充值成为会员，你得 1 杯免费；不限次数、不限时间。' },
    ];
    if ((lot.enabled ?? 0) === 1) {
      list.push({ scene: 'lottery', title: '每单抽奖，必有奖', desc: '会员每付款一单送 1 次抽奖机会，每抽必有奖；红包和免单直接进余额，神秘礼品到店出示订单领取。' });
      if (mk.newcomerLotteryMode !== MARKETING.NEWCOMER_OFF) {
        list.push({
          scene: 'newcomer',
          title: '新人首单也能抽',
          desc: mk.newcomerLotteryMode === MARKETING.NEWCOMER_INVITED_ONLY
            ? '通过好友分享进来的新朋友，第一笔付款订单送 1 次抽奖，不用先充值。'
            : '第一次在小程序付款下单，送 1 次抽奖，不用先充值。',
        });
      }
    }
    return { gameplay: list };
  }

  async getLotteryStatus() {
    const [cfg, prizes, box] = await Promise.all([
      this.loadLotteryConfig(),
      this.loadLotteryPool(),
      this.prisma.lotteryBox.findFirst({ where: { status: 1 }, select: { remainingSlots: true } }),
    ]);
    const boxRemaining = box?.remainingSlots ?? 0;
    return {
      enabled: (cfg.enabled ?? 0) === 1,
      poolCount: prizes.length,
      boxRemaining,
      // 当前箱还有签也算可玩：配置被清空时，不能让已经开好的箱消失
      playable: prizes.length > 0 || boxRemaining > 0,
    };
  }

  /**
   * 抽一次：原子占票 → 从当前箱原子占签（SKIP LOCKED）→ 发奖。
   * 锁只用于「开新箱」（低频）；正常抽签不锁配置行，多人可并行从同一箱抽不同的签。
   * 月预算只记实际返余额面额，不作硬控；任何异常都会回滚门票和签位。
   */
  async drawLottery(userId: number) {
    const [cfg, member, tickets] = await Promise.all([
      this.loadLotteryConfig(),
      this.isMember(userId),
      this.prisma.lotteryTicket.count({ where: { userId, status: 1 } }),
    ]);
    if ((cfg.enabled ?? 0) !== 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '活动暂未开始');
    // 有票就能抽：会员每单一张；非会员只可能持有「新人首单」那一张
    if (tickets <= 0) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, member ? '抽奖机会用完啦，下一单再来' : '充值成为会员后，每单都能抽奖');
    }
    const month = this.currentBudgetMonth();
    const rand01 = Math.random();
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const box = await this.prisma.lotteryBox.findFirst({ where: { status: 1 }, orderBy: { id: 'desc' } });
      if (!box || box.remainingSlots <= 0) {
        await this.ensureLotteryBox(cfg.id);
        continue;
      }
      try {
        return await this.drawInTx(box, userId, month, rand01);
      } catch (e) {
        if (e instanceof RetryLottery) continue;
        throw e;
      }
    }
    throw new BizError(ErrorCode.VALIDATION_ERROR, '抽奖的人有点多，请再试一次');
  }

  private async drawInTx(box: any, userId: number, month: string, rand01: number) {
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // 1) 占票：同一用户并发时，抢不到这张就换下一张
      let ticket: any = null;
      for (let attempt = 0; attempt < 5 && !ticket; attempt += 1) {
        const candidate = await tx.lotteryTicket.findFirst({ where: { userId, status: 1 }, orderBy: { id: 'asc' } });
        if (!candidate) break;
        const took = await tx.lotteryTicket.updateMany({
          where: { id: candidate.id, status: 1 },
          data: { status: 2, usedAt: new Date() },
        });
        if (took.count === 1) ticket = candidate;
      }
      if (!ticket) throw new BizError(ErrorCode.VALIDATION_ERROR, '抽奖机会用完啦');

      // 2) 占签：SKIP LOCKED 让并发抽奖各拿一张，不互相等
      const rows = await tx.$queryRaw<{ id: number }[]>`
        SELECT id FROM lottery_box_slots
         WHERE box_id = ${box.id} AND status = 1
         ORDER BY slot_no ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED
      `;
      const slotId = Number(rows[0]?.id);
      if (!slotId) throw new RetryLottery();
      const claimed = await tx.lotteryBoxSlot.updateMany({
        where: { id: slotId, status: 1 },
        data: { status: 2, userId, orderId: ticket.orderId ?? null, drawnAt: new Date() },
      });
      if (claimed.count !== 1) throw new RetryLottery();
      const slot = await tx.lotteryBoxSlot.findUnique({ where: { id: slotId } });
      if (!slot) throw new RetryLottery();

      // 3) 扣箱进度：条件更新，箱已空就回滚重试
      const boxTook = await tx.lotteryBox.updateMany({
        where: { id: box.id, status: 1, remainingSlots: { gt: 0 } },
        data: { remainingSlots: { decrement: 1 } },
      });
      if (boxTook.count !== 1) throw new RetryLottery();
      await tx.lotteryBox.updateMany({ where: { id: box.id, remainingSlots: 0 }, data: { status: 2 } });
      const after = await tx.lotteryBox.findUnique({ where: { id: box.id }, select: { remainingSlots: true } });
      const remainingSlots = after?.remainingSlots ?? 0;

      const picked: any = slot.prizeSnapshot;
      const order = ticket.orderId
        ? await tx.order.findUnique({ where: { id: ticket.orderId }, select: { paidAmount: true, finalAmount: true } })
        : null;
      const orderPaid = order?.paidAmount ?? order?.finalAmount ?? 0;
      if (Number(picked.type) === PRIZE_TYPE.FREE_ORDER && orderPaid <= 0) {
        throw new BizError(ErrorCode.VALIDATION_ERROR, '订单实付信息异常，请联系门店');
      }
      const isGift = Number(picked.type) === PRIZE_TYPE.GIFT;
      const amount = isGift ? 0 : prizeAmountCents(picked, orderPaid, rand01);

      if (amount > 0) {
        await this.addBalance(userId, amount, MEMBER.BALANCE_LOTTERY_WIN, {
          orderId: ticket.orderId ?? null,
          remark: `抽奖中奖：${picked.name}`,
        }, tx);
        // 对账参考：只累加实际面额，不再判断 accrued_cents 是否足够。
        await tx.lotteryBudget.upsert({
          where: { month },
          create: { month, usedCents: amount },
          update: { usedCents: { increment: amount } },
        });
      }
      const log = await tx.lotteryDrawLog.create({
        data: {
          userId,
          orderId: ticket.orderId ?? null,
          prizeId: picked.id ?? null,
          boxSlotId: slot.id,
          prizeName: picked.name,
          prizeType: Number(picked.type),
          amountCents: amount,
          giftDesc: isGift ? picked.giftDesc : null,
          giftStatus: isGift ? 1 : 0,
          month,
        },
      });

      const kind = isGift ? 'gift'
        : Number(picked.type) === PRIZE_TYPE.CASH ? 'cash'
          : Number(picked.type) === PRIZE_TYPE.FREE_ORDER ? 'freeOrder'
            : 'mystery';
      return {
        kind,
        name: picked.name,
        prizeId: picked.id ?? null,
        amountCents: amount,
        orderId: ticket.orderId ?? null,
        logId: log.id,
        giftStatus: log.giftStatus,
        giftDesc: log.giftDesc,
        createdAt: log.createdAt,
        box: { round: box.round, totalSlots: box.totalSlots, remainingSlots },
      };
    }, { timeout: 10_000 });
  }


}
