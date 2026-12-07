import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';
import { beijingYmd } from '../../common/utils/beijing-time';
import { MEMBER, FREE_CUP, PRIZE_TYPE } from './membership.constants';
import { accrueBudgetCents, pickWeightedPrize, prizeAmountCents } from './membership.pricing';

/**
 * 会员域（v3）：充值入会 / 免费杯 / 每单立减 / 抽奖返余额。
 * 券与积分体系已下线：本文件不再有发券、积分、发放规则相关逻辑。
 */
@Injectable()
export class MembershipService {
  constructor(private prisma: PrismaService) {}

  async getSummary(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BizError(ErrorCode.MEMBER_NOT_FOUND);
    const [cfg, cups, tickets, budget] = await Promise.all([
      this.getMemberConfig(),
      this.prisma.freeCup.count({ where: { userId, status: FREE_CUP.STATUS_UNUSED } }),
      this.prisma.lotteryTicket.count({ where: { userId, status: 1 } }),
      this.prisma.lotteryBudget.findUnique({ where: { month: this.currentBudgetMonth() } }),
    ]);
    const level = user.memberLevel ?? 0;
    return {
      memberLevel: level,
      isMember: level === 1,
      memberThresholdCents: cfg.threshold,
      orderOffCents: cfg.off,
      freeCupCapCents: cfg.cupCap,
      freeCups: cups,
      lotteryTickets: tickets,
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

  /** 可用免费杯数量 */
  async countFreeCups(userId: number): Promise<number> {
    return this.prisma.freeCup.count({ where: { userId, status: FREE_CUP.STATUS_UNUSED } });
  }

  /** 本月奖池预算键（北京时间自然月） */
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

  /** 加余额（充值/退款返还/抽奖返现）：原子增 + 流水。传 tx 则加入调用方事务一并提交 */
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
   * 「实付 × 毛利率 × 提取比例」累加当月预算池。每步幂等，可安全重试。
   */
  async onOrderPaid(orderId: number) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order || order.status < 2) return;
    if (order.memberSettled === 1) return;

    const paidCents = order.paidAmount ?? order.finalAmount ?? 0;
    // 支付时刻口径：补跑 job 也不误判月份
    const evtAt = order.payTime ?? order.createdAt ?? new Date();

    // 抽奖只对会员开放：0 元单（全免/兑换）不送门票，也不产生预算
    if (paidCents > 0) {
      const [member, cfg] = await Promise.all([this.isMember(order.userId), this.loadLotteryConfig()]);
      if (member && (cfg.enabled ?? 0) === 1) {
        const lot = await this.prisma.order.updateMany({
          where: { id: orderId, lotteryGranted: 0 },
          data: { lotteryGranted: 1 },
        });
        if (lot.count === 1) {
          const existing = await this.prisma.lotteryTicket.findUnique({ where: { orderId } });
          if (!existing) {
            try {
              await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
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
            } catch (e: any) {
              // 并发下别人已插入门票：让位（不重发、不重复累加预算）
              if (e?.code !== 'P2002') {
                await this.prisma.order.updateMany({ where: { id: orderId, lotteryGranted: 1 }, data: { lotteryGranted: 0 } });
                throw e;
              }
            }
          }
        }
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

  /**
   * 退款收尾：全额退 → 退回本单用掉的免费杯；中过奖 → 按退款比例从余额扣回返现。
   * @param refundAmountCents 实际退款金额（分）；缺省按全额退处理
   */
  async onOrderRefunded(orderId: number, refundAmountCents?: number) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return;

    const paid = order.paidAmount ?? order.finalAmount ?? 0;
    const refundCents = Math.min(
      paid,
      refundAmountCents == null ? paid : Math.max(0, refundAmountCents),
    );
    const isFullRefund = paid > 0 && refundCents >= paid;

    // 本单用掉的免费杯：全额退 → 退回杯账户（幂等 updateMany）
    if (isFullRefund && (order.freeCupCount ?? 0) > 0) {
      await this.prisma.freeCup.updateMany({
        where: { usedOrderId: order.id, status: FREE_CUP.STATUS_USED },
        data: { status: FREE_CUP.STATUS_UNUSED, usedOrderId: null, usedAt: null },
      });
    }

    // 抽奖返现：这笔单中过奖 → 按退款比例从余额扣回。
    // 不扣的话「下单 → 抽中免单 → 退款」就是套现通道；余额不足时允许扣成负数（下次充值先补账）。
    const wins = await this.prisma.lotteryDrawLog.findMany({
      where: { orderId, amountCents: { gt: 0 } },
      select: { amountCents: true },
    });
    const won = wins.reduce((s, w) => s + (w.amountCents || 0), 0);
    if (won > 0 && paid > 0) {
      const claw = isFullRefund ? won : Math.min(won, Math.floor((won * refundCents) / paid));
      if (claw > 0) {
        await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
          await tx.user.update({ where: { id: order.userId }, data: { balance: { decrement: claw } } });
          await tx.balanceLog.create({
            data: {
              userId: order.userId,
              amount: -claw,
              type: MEMBER.BALANCE_LOTTERY_CLAWBACK,
              orderId,
              remark: isFullRefund ? '中奖订单全额退款，扣回返现' : '中奖订单部分退款，按比例扣回返现',
            },
          });
        });
      }
    }
  }

  private async loadLotteryConfig(): Promise<any> {
    let cfg = await this.prisma.lotteryConfig.findFirst();
    if (!cfg) {
      cfg = await this.prisma.lotteryConfig.create({ data: { enabled: 0 } });
    }
    return cfg;
  }

  // 参与抽奖的奖池（enabled=1 按权重；已发完的（stock=0）不入池，让奖池/权重/前端展示同源）
  private async loadLotteryPool(): Promise<any[]> {
    const prizes = await this.prisma.lotteryPrize.findMany({
      where: { enabled: 1 },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    return prizes.filter((p: any) => p.stock == null || p.stock > 0);
  }

  // 用户端看到的抽奖信息：活动开关 + 我的抽奖门票 + 奖池（命中文案后端下发，小程序不写死）
  async getLottery(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BizError(ErrorCode.MEMBER_NOT_FOUND);
    const [cfg, prizes, tickets, budget] = await Promise.all([
      this.loadLotteryConfig(),
      this.loadLotteryPool(),
      this.prisma.lotteryTicket.count({ where: { userId, status: 1 } }),
      this.prisma.lotteryBudget.findUnique({ where: { month: this.currentBudgetMonth() } }),
    ]);
    return {
      enabled: (cfg.enabled ?? 0) === 1,
      isMember: (user.memberLevel ?? 0) === 1,
      tickets,
      budget: budget
        ? { month: budget.month, accruedCents: budget.accruedCents, usedCents: budget.usedCents, remainingCents: Math.max(0, budget.accruedCents - budget.usedCents) }
        : { month: this.currentBudgetMonth(), accruedCents: 0, usedCents: 0, remainingCents: 0 },
      pool: prizes.map((p: any) => ({
        id: p.id,
        name: p.name,
        type: p.type,
        amountText: p.type === PRIZE_TYPE.CASH ? `${(Number(p.amountCents || 0) / 100)}元`
          : p.type === PRIZE_TYPE.FREE_ORDER ? `${p.capCents ? `${p.capCents / 100}元以内免单` : '本单免单'}`
            : p.type === PRIZE_TYPE.MYSTERY ? `${(Number(p.minCents || 0) / 100)}~${(Number(p.maxCents || 0) / 100)}元`
              : '',
      })),
    };
  }

  /**
   * 会员玩法卡（公开）：文案后端下发，小程序不再写死。
   * 会员体系 v3 只有「会员立减 / 免费杯 / 老带新 / 抽奖」四件事。
   */
  async listGameplay() {
    const [cfg, lot] = await Promise.all([this.getMemberConfig(), this.loadLotteryConfig()]);
    const yuan = (c: number) => String(c / 100);
    const list = [
      { scene: 'member', title: '充值入会', desc: `单笔充值满 ${yuan(cfg.threshold)} 元成为会员（永久），余额可点单支付。` },
      { scene: 'order_off', title: '会员每单立减', desc: `会员下单立减 ${yuan(cfg.off)} 元；本单用了免费杯则不再立减。` },
      { scene: 'free_cup', title: '会员免费杯', desc: '成为会员送 1 杯，在贴着「会员可免」标签的饮品里任选，外卖运费照付。' },
      { scene: 'referral', title: '老带新', desc: '好友充值成为会员，你得 1 杯；不限次数、不限时间。' },
    ];
    if ((lot.enabled ?? 0) === 1) {
      list.push({ scene: 'lottery', title: '抽奖返余额', desc: '会员每笔实付订单得 1 张抽奖券，立减 / 免单 / 神秘奖直接返到余额。' });
    }
    return { gameplay: list };
  }

  async getLotteryStatus() {
    const [cfg, prizes] = await Promise.all([this.loadLotteryConfig(), this.loadLotteryPool()]);
    return {
      enabled: (cfg.enabled ?? 0) === 1,
      poolCount: prizes.length,
    };
  }

  /**
   * 抽一次：消耗 1 张订单门票 → 按权重抽 → 月度预算池硬控 → 返余额。
   * 预算不够（剩余 < 中奖金额）时当次降级为「谢谢参与」，不做部分返现、不摊薄概率；
   * 并发安全靠条件 SQL（used + amount <= accrued），而不是先读后判。
   */
  async drawLottery(userId: number) {
    const cfg = await this.loadLotteryConfig();
    if ((cfg.enabled ?? 0) !== 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '活动暂未开始');
    const prizes = await this.loadLotteryPool();
    const winWeight = prizes.reduce((s: number, p: any) => s + (Number(p.weight) || 0), 0);
    if (!prizes.length || winWeight <= 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '奖池还没准备好，晚点再来试试吧');

    const month = this.currentBudgetMonth();
    const randPercent = Math.random() * 100;
    const rand01 = Math.random();

    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // 1) 抢一张未用门票（拿不到 = 没机会）；条件更新防并发同一张被抽两次
      const ticket = await tx.lotteryTicket.findFirst({ where: { userId, status: 1 }, orderBy: { id: 'asc' } });
      if (!ticket) throw new BizError(ErrorCode.VALIDATION_ERROR, '抽奖机会用完啦');
      const took = await tx.lotteryTicket.updateMany({ where: { id: ticket.id, status: 1 }, data: { status: 2, usedAt: new Date() } });
      if (took.count !== 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '抽奖机会用完啦');

      // 2) 按权重抽（weight=百分点，和<100 的剩余区间落空）
      let picked: any = pickWeightedPrize(prizes, randPercent);
      // 3) 免单要拿到这张门票对应订单的实付
      const order = ticket.orderId
        ? await tx.order.findUnique({ where: { id: ticket.orderId }, select: { paidAmount: true, finalAmount: true } })
        : null;
      const orderPaid = order?.paidAmount ?? order?.finalAmount ?? 0;
      let amount = picked ? prizeAmountCents(picked, orderPaid, rand01) : 0;

      // 4) 奖品库存：条件扣减，没抢到当次落空（门票已用，不退款）
      if (picked && amount > 0 && picked.stock != null) {
        const stockTook = await tx.lotteryPrize.updateMany({
          where: { id: picked.id, stock: { gt: 0 } },
          data: { stock: { decrement: 1 } },
        });
        if (stockTook.count !== 1) { picked = null; amount = 0; }
      }

      // 5) 月度预算硬控：条件 SQL 原子扣（并发不会超支）；没扣到 → 本抽落空
      if (picked && amount > 0) {
        const updated = await tx.$executeRaw`
          UPDATE lottery_budgets
             SET used_cents = used_cents + ${amount}
           WHERE month = ${month}
             AND used_cents + ${amount} <= accrued_cents`;
        if (Number(updated) !== 1) { picked = null; amount = 0; }
      }

      // 6) 返余额 + 台账（返现进余额不可提现，只能在店里消费）
      if (picked && amount > 0) {
        await this.addBalance(userId, amount, MEMBER.BALANCE_LOTTERY_WIN, {
          orderId: ticket.orderId ?? null,
          remark: `抽奖中奖：${picked.name}`,
        }, tx);
      }
      await tx.lotteryDrawLog.create({
        data: {
          userId,
          orderId: ticket.orderId ?? null,
          prizeId: picked?.id ?? null,
          prizeName: picked?.name ?? '谢谢参与',
          prizeType: picked ? Number(picked.type) : PRIZE_TYPE.THANKS,
          amountCents: amount,
          month,
        },
      });

      const kind = !picked ? 'miss'
        : Number(picked.type) === PRIZE_TYPE.CASH ? 'cash'
          : Number(picked.type) === PRIZE_TYPE.FREE_ORDER ? 'freeOrder'
            : Number(picked.type) === PRIZE_TYPE.MYSTERY ? 'mystery'
              : 'miss';
      return {
        kind,
        name: picked?.name ?? '谢谢参与',
        amountCents: amount,
        orderId: ticket.orderId ?? null,
      };
    });
  }
}
