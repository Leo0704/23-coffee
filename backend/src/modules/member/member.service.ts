import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Errors } from '../../common/utils/business';
import {
  BEIJING_TZ,
  beijingDatePlusDays,
  beijingDiffCalendarDays,
  beijingMonthRange,
  beijingMonthsAgo,
  beijingStartOfDay,
  beijingYearStart,
  beijingYmd,
} from '../../common/utils/beijing-time';
import { MEMBER } from './member.constants';

@Injectable()
export class MemberService {
  private readonly logger = new Logger('Member');

  constructor(private prisma: PrismaService) {}

  /** 是否暂停发营销券（熔断开关，可用环境变量临时打开） */
  isPromoFrozen(): boolean {
    return process.env.MEMBER_PROMO_FROZEN === '1';
  }

  async getSummary(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw Errors.authFail();
    const points = user.points ?? 0;
    // 进度文案跟发放规则走：milestone 规则停用就不展示「还差 ¥X」，不宣传不发的事
    const msRule = await this.getGrantRule('milestone');
    const msParams = this.ruleParams(msRule);
    const msStep = Math.max(1, Number(msParams.stepCents ?? MEMBER.MILESTONE_STEP_CENTS));
    const msNextAt = (Math.floor((user.paidAmountAccum ?? 0) / msStep) + 1) * msStep;
    const toNextCouponCents = msRule ? Math.max(0, msNextAt - (user.paidAmountAccum ?? 0)) : 0;
    // 本月拉新得券进度（只读）
    const rfRule = await this.getGrantRule('referral');
    const inviteMonthCount = rfRule ? await this.countGrantedThisMonth(userId, rfRule.couponId!) : 0;
    const rfParams = this.ruleParams(rfRule);
    // 玩法开关（跟发放规则走）：规则停用的活动不在小程序宣传
    const bdRule = await this.getGrantRule('birthday');
    const bdParams = this.ruleParams(bdRule);
    const features = {
      milestone: !!msRule,
      referral: !!rfRule,
      birthday: !!bdRule,
    };
    return {
      points,
      balance: user.balance ?? 0,
      birthday: user.birthday ? this.formatBirthday(user.birthday) : null,
      birthdayModifyCount: user.birthdayModifyCount ?? 0,
      invitationCode: user.invitationCode,
      paidAmountAccum: user.paidAmountAccum ?? 0,
      toNextCouponCents,
      toNextCouponYuan: (toNextCouponCents / 100).toFixed(0),
      inviteMonthCount,
      inviteMonthCap: Math.max(0, Number(rfParams.monthlyCap ?? MEMBER.REFERRAL_MONTHLY_CAP)),
      features,
    };
  }

  async listPointLogs(userId: number, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 50);
    const [list, total] = await Promise.all([
      this.prisma.pointLog.findMany({
        where: { userId },
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.pointLog.count({ where: { userId } }),
    ]);
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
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

  private formatBirthday(d: Date): string {
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  async setBirthday(userId: number, birthday: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday)) throw Errors.paramInvalid('生日格式应为 YYYY-MM-DD');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw Errors.authFail();

    // 防「临近生日才填写」薅当次 88 折（按北京日历）
    const parts = birthday.split('-').map(Number);
    const yy = parts[0];
    const mm = parts[1];
    const dd = parts[2];
    const probe = new Date(Date.UTC(yy, mm - 1, dd));
    if (probe.getUTCFullYear() !== yy || probe.getUTCMonth() !== mm - 1 || probe.getUTCDate() !== dd) {
      throw Errors.paramInvalid('生日日期不存在');
    }
    const { year } = beijingYmd();
    let diffDays = beijingDiffCalendarDays({ year, month: mm, day: dd });
    if (diffDays < 0) {
      diffDays = beijingDiffCalendarDays({ year: year + 1, month: mm, day: dd });
    }
    if (diffDays >= 0 && diffDays <= 3) {
      throw Errors.paramInvalid('生日前 3 天内不可设置/修改，请过后再填');
    }

    // 存成 UTC 日期，避免时区把「日」弄偏
    const birthdayDate = probe;
    const data: any = {};
    if (!user.birthday) {
      data.birthday = birthdayDate;
    } else if ((user.birthdayModifyCount ?? 0) >= 1) {
      throw Errors.paramInvalid('生日只能修改一次');
    } else {
      data.birthday = birthdayDate;
      data.birthdayModifyCount = (user.birthdayModifyCount ?? 0) + 1;
    }
    await this.prisma.user.update({ where: { id: userId }, data });
    return this.getSummary(userId);
  }

  /** 注册礼 + 可选邀请绑定（仅新用户调用一次） */
  async onRegister(userId: number, invitationCode?: string) {
    if (invitationCode) {
      const inviter = await this.prisma.user.findFirst({
        where: { invitationCode, deletedAt: null },
      });
      if (inviter && inviter.id !== userId) {
        await this.prisma.user.updateMany({
          where: { id: userId, invitedBy: null },
          data: { invitedBy: inviter.id },
        });
      }
    }
    // 注册礼幂等（含老数据）：已有注册礼积分流水即视为已发过，不重复发——
    // 首次注册发放失败（DB 抖动）的号没有流水，会在下次登录时由 auth 兜底补发
    const existed = await this.prisma.pointLog.count({
      where: { userId, type: MEMBER.POINT_REGISTER },
    });
    if (existed > 0) return;
    // 注册礼：读 register 规则（规则停用 = 不送；送积分/发券由 rewardType 决定）
    const rule = await this.getGrantRule('register');
    if (rule) {
      if (rule.rewardType === 2 && (rule.pointsAmount ?? 0) > 0) {
        await this.addPoints(userId, rule.pointsAmount!, MEMBER.POINT_REGISTER, null, '注册礼');
      } else if (rule.rewardType === 1 && rule.couponId) {
        const now = new Date();
        const validTo = new Date(now.getTime() + (rule.coupon?.validDays ?? 30) * 86400000);
        await this.grantCoupon(userId, rule.couponId, now, validTo);
      }
    }
    await this.grantRegisterLotteryChances(userId);
  }

  async addPoints(userId: number, amount: number, type: number, orderId?: number | null, remark?: string) {
    if (!amount) return;
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { points: { increment: amount } },
      }),
      this.prisma.pointLog.create({
        data: { userId, amount, type, orderId: orderId ?? null, remark },
      }),
    ]);
  }

  /** 原子扣分，余额不足则失败。扣减与流水同事务：任一步失败整体回滚，账（ΣpointLog==points）永不分叉 */
  async deductPoints(userId: number, amount: number, type: number, orderId?: number | null, remark?: string) {
    if (amount <= 0) return;
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const r = await tx.user.updateMany({
        where: { id: userId, points: { gte: amount } },
        data: { points: { decrement: amount } },
      });
      if (r.count !== 1) throw Errors.paramInvalid('积分不足');
      await tx.pointLog.create({
        data: { userId, amount: -amount, type, orderId: orderId ?? null, remark },
      });
    });
  }

  /** 加余额（充值/退款返还）：原子增 + 流水。传 tx 则加入调用方事务一并提交 */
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

  /** 原子扣余额，不足则失败（防并发超扣，照 deductPoints）。传 tx 则加入调用方事务 */
  async deductBalance(
    userId: number,
    amount: number,
    type: number,
    opts?: { orderId?: number | null; operatorId?: number | null; remark?: string },
    tx?: any,
  ) {
    if (amount <= 0) return;
    const db = tx || this.prisma;
    const r = await db.user.updateMany({
      where: { id: userId, balance: { gte: amount } },
      data: { balance: { decrement: amount } },
    });
    if (r.count !== 1) throw Errors.paramInvalid('余额不足');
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

  private async ensureCouponTemplate(opts: {
    name: string;
    type: number;
    discountCents?: number;
    discountRate?: number;
    thresholdCents?: number | null;
    validDays: number;
  }) {
    let coupon = await this.prisma.coupon.findFirst({ where: { name: opts.name } });
    if (!coupon) {
      coupon = await this.prisma.coupon.create({
        data: {
          name: opts.name,
          type: opts.type,
          discountCents: opts.discountCents ?? 0,
          discountRate: opts.discountRate ?? null,
          thresholdCents: opts.thresholdCents ?? null,
          validDays: opts.validDays,
          perUserLimit: 99,
          sponsor: 1,
          isActive: 1,
        },
      });
    }
    return coupon;
  }

  async grantCoupon(userId: number, couponId: number, validFrom: Date, validTo: Date) {
    return this.prisma.userCoupon.create({
      data: { userId, couponId, status: 1, validFrom, validTo },
    });
  }

  private async countGrantedThisMonth(userId: number, couponId: number) {
    const { from, to } = beijingMonthRange();
    return this.prisma.userCoupon.count({
      where: { userId, couponId, createdAt: { gte: from, lt: to } },
    });
  }

  /** 支付成功后：加积分、满额券、拉新券、抽奖次数。每步可单独重试，不重复发。 */
  async onOrderPaid(orderId: number) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order || order.status < 2) return;
    if (order.memberSettled === 1) return;

    const paidCents = order.paidAmount ?? order.finalAmount ?? 0;
    // 消费返积分比例：读 consume_points 规则（centsPerPoint 多少分=1分；规则停用 = 不返分）
    // 幂等抢占用 earnPoints 值本身，比例变更不影响已发订单的对账。
    const cpRule = await this.getGrantRule('consume_points');
    const cpParams = this.ruleParams(cpRule);
    const centsPerPoint = Math.max(1, Number(cpParams.centsPerPoint ?? 100));
    const earnPoints = cpRule && cpRule.rewardType === 2 && (cpRule.pointsAmount ?? 0) > 0
      ? Math.floor((paidCents / centsPerPoint) * cpRule.pointsAmount!) // 默认 100 分 = 1 分
      : 0;

    // 幂等抢占：只有尚未记过 earned 的订单才能发分，防回调/并发双发
    if (earnPoints > 0) {
      const claimed = await this.prisma.order.updateMany({
        where: { id: orderId, pointsEarned: 0 },
        data: { pointsEarned: earnPoints },
      });
      if (claimed.count === 1) {
        try {
          await this.addPoints(order.userId, earnPoints, MEMBER.POINT_ORDER, orderId, `订单${order.orderNo}`);
        } catch (e) {
          await this.prisma.order.updateMany({
            where: { id: orderId, pointsEarned: earnPoints },
            data: { pointsEarned: 0 },
          });
          throw e;
        }
      }
    }

    // 满额进度与积分发放拆开：实付不到 1 元也要累加，且失败可补跑
    const acc = await this.prisma.order.updateMany({
      where: { id: orderId, accumPosted: 0 },
      data: { accumPosted: 1 },
    });
    if (acc.count === 1 && paidCents > 0) {
      try {
        await this.tryMilestoneCoupons(order.userId, paidCents);
      } catch (e) {
        await this.prisma.order.updateMany({
          where: { id: orderId, accumPosted: 1 },
          data: { accumPosted: 0 },
        });
        throw e;
      }
    }

    // 抽奖机会仅「真实支付单」送（paidCents>0）：0 元免单/积分兑换不是支付，不送次数
    // （否则“兑换→作废”可循环赚抽奖次数）。paidAmount=0 的单直接跳过本段。
    if (paidCents > 0) {
      const lot = await this.prisma.order.updateMany({
        where: { id: orderId, lotteryGranted: 0 },
        data: { lotteryGranted: 1 },
      });
      if (lot.count === 1) {
        try {
          await this.grantOrderLotteryChances(order.userId);
        } catch (e) {
          await this.prisma.order.updateMany({
            where: { id: orderId, lotteryGranted: 1 },
            data: { lotteryGranted: 0 },
          });
          throw e;
        }
      }
    }

    await this.tryReferralReward(order.userId, orderId, paidCents);

    await this.prisma.order.updateMany({
      where: { id: orderId, memberSettled: 0 },
      data: { memberSettled: 1 },
    });
  }

  /**
   * 读自动发放规则（grant_rules）。所有“系统自动发券/送积分”的开关、奖励内容、触发参数都从这来，
   * 代码只认事件不认券名。规则停用/券停用 → 不发（只记累计/跳过，不报错）。
   */
  private async getGrantRule(scene: string) {
    const rule = await this.prisma.grantRule.findUnique({ where: { scene }, include: { coupon: true } });
    if (!rule || rule.isActive !== 1) return null;
    if (rule.rewardType === 1 && (!rule.couponId || !rule.coupon || rule.coupon.isActive !== 1)) return null;
    return rule;
  }

  private ruleParams(rule: any): any {
    return (rule?.params && typeof rule.params === 'object' && !Array.isArray(rule.params)) ? rule.params : {};
  }

  /**
   * 满额礼（发券）：读 milestone 规则。停用时只记累计不发券；重新启用后按累计自动补档（受月上限约束）。
   */
  private async tryMilestoneCoupons(userId: number, paidCents: number) {
    if (this.isPromoFrozen() || paidCents <= 0) return;
    const rule = await this.getGrantRule('milestone');
    const p = this.ruleParams(rule);
    const stepCents = Math.max(1, Number(p.stepCents ?? MEMBER.MILESTONE_STEP_CENTS));
    const monthlyCap = Math.max(0, Number(p.monthlyCap ?? MEMBER.MILESTONE_MONTHLY_CAP));
    const validDays = rule?.coupon?.validDays ?? MEMBER.COUPON_VALID_DAYS;

    // 先原子累加实付，再按最新累计发券，降低并发丢更新
    await this.prisma.user.update({
      where: { id: userId },
      data: { paidAmountAccum: { increment: paidCents } },
    });
    // 规则停用：只记累计不发券（票已入累计，重开后自动补档）
    if (!rule) return;
    // 累计已加上后不再抛错，避免调用方回滚标记导致同一笔实付被加两次。
    // 行锁事务：level 推进/发券/落库串行化，杜绝两笔支付并发时同档双发（M9）
    try {
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const rows: any = await tx.$queryRaw`SELECT coupon_milestone_level AS lvl, paid_amount_accum AS accum FROM users WHERE id = ${userId} FOR UPDATE`;
        const row = rows?.[0];
        if (!row) return;
        const level = Number(row.lvl ?? 0);
        const targetLevel = Math.floor(Number(row.accum ?? 0) / stepCents);
        const monthCount = await this.countGrantedThisMonth(userId, rule.couponId!);
        const toGrant = Math.min(targetLevel - level, monthlyCap - monthCount);
        if (toGrant <= 0) return;
        const now = new Date();
        const validTo = new Date(now.getTime() + validDays * 86400000);
        for (let i = 0; i < toGrant; i++) {
          await tx.userCoupon.create({ data: { userId, couponId: rule.couponId!, status: 1, validFrom: now, validTo } });
        }
        await tx.user.update({ where: { id: userId }, data: { couponMilestoneLevel: level + toGrant } });
      });
    } catch (e: any) {
      this.logger.error(`milestone coupons user ${userId}: ${e?.message || e}`);
    }
  }

  private async tryReferralReward(buyerId: number, orderId: number, paidCents: number) {
    if (this.isPromoFrozen() || paidCents <= 0) return;
    const buyer = await this.prisma.user.findUnique({ where: { id: buyerId } });
    if (!buyer?.invitedBy || buyer.inviteRewardDone) return;

    // 仅首笔实付成功订单触发；已 done=1 说明奖励已处理（或首单被更早实付单占用），直接返回
    const priorPaid = await this.prisma.order.count({
      where: {
        userId: buyerId,
        id: { not: orderId },
        status: { in: [2, 8] },
        paidAmount: { gt: 0 },
      },
    });
    if (priorPaid > 0 && buyer.inviteRewardDone === 1) return;

    const rule = await this.getGrantRule('referral');
    if (!rule) return; // 规则停用/券停用 = 活动关闭，不发
    const p = this.ruleParams(rule);
    const monthlyCap = Math.max(0, Number(p.monthlyCap ?? MEMBER.REFERRAL_MONTHLY_CAP));
    const validDays = rule.coupon?.validDays ?? MEMBER.COUPON_VALID_DAYS;
    // 邀请人月上限先判、后置 done：cap 满时不发券也不置标记（顺延），
    // 待 cap 释放后（下月）被邀请人再下任一实付单时补发，奖励不再被吞。
    const monthCount = await this.countGrantedThisMonth(buyer.invitedBy, rule.couponId!);
    if (monthCount >= monthlyCap) return;

    // cap 内：抢占置 done（并发多单只发一次），抢不到说明别的单已处理
    const marked = await this.prisma.user.updateMany({
      where: { id: buyerId, inviteRewardDone: 0 },
      data: { inviteRewardDone: 1 },
    });
    if (marked.count !== 1) return;

    const now = new Date();
    const validTo = new Date(now.getTime() + validDays * 86400000);
    const uc = await this.grantCoupon(buyer.invitedBy, rule.couponId!, now, validTo);
    await this.prisma.user.update({
      where: { id: buyerId },
      data: { inviteRewardCouponId: uc.id },
    });
    try {
      await this.prisma.notification.create({
        data: {
          userId: buyer.invitedBy,
          type: 5,
          title: '老带新奖励到账',
          content: '好友完成首单，6 元无门槛券已放入卡包',
          link: '/pages/coupons/coupons',
          relatedId: uc.id,
        },
      });
    } catch {}
  }

  /**
   * 退款后回滚本单积分；作废未使用的拉新券。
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

    // 幂等：积分发放回滚只做一次（用 pointsEarned 抢占清零）
    if ((order.pointsEarned ?? 0) > 0) {
      const earned = order.pointsEarned;
      // 部分退：按退款比例扣回积分；全额退：扣回本单全部已发积分
      const pointsToClaw = isFullRefund
        ? earned
        : Math.min(earned, Math.floor((earned * refundCents) / paid));
      const claimed = await this.prisma.order.updateMany({
        where: { id: orderId, pointsEarned: { gt: 0 } },
        data: { pointsEarned: Math.max(0, earned - pointsToClaw) },
      });
      if (claimed.count === 1 && pointsToClaw > 0) {
        const user = await this.prisma.user.findUnique({ where: { id: order.userId } });
        const deduct = Math.min(user?.points ?? 0, pointsToClaw);
        if (deduct > 0) {
          // 扣回与流水同事务，账不分叉
          await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
            await tx.user.update({
              where: { id: order.userId },
              data: { points: { decrement: deduct } },
            });
            await tx.pointLog.create({
              data: {
                userId: order.userId,
                amount: -deduct,
                type: MEMBER.POINT_REFUND,
                orderId,
                remark: isFullRefund ? '退款回滚积分' : '部分退款按比例回滚积分',
              },
            });
          });
        }
      }
    }

    // 累计实付按实退金额回退：与积分是否发过无关（发分失败的单退款也要回退累计，
    // 否则满额档位虚高）。幂等用 accumPosted 抢占，防同一单重复回退。
    if (refundCents > 0) {
      const accClaimed = await this.prisma.order.updateMany({
        where: { id: orderId, accumPosted: 1 },
        data: { accumPosted: 0 },
      });
      if (accClaimed.count === 1) {
        const user2 = await this.prisma.user.findUnique({ where: { id: order.userId } });
        const back = Math.min(refundCents, user2?.paidAmountAccum ?? 0);
        if (back > 0) {
          await this.prisma.user.update({
            where: { id: order.userId },
            data: { paidAmountAccum: { decrement: back } },
          });
        }
        // 满额档位回退：作废多出来的「未使用」3 元券，已核销的不追
        await this.reconcileMilestoneAfterRefund(order.userId);
      }
    }

    // 积分兑换单：仅全额退时退回消耗的积分（部分退不退兑换分）
    if (isFullRefund && (order.pointsUsed ?? 0) > 0) {
      const restored = await this.prisma.order.updateMany({
        where: { id: orderId, pointsUsed: { gt: 0 } },
        data: { pointsUsed: 0 },
      });
      if (restored.count === 1) {
        await this.addPoints(order.userId, order.pointsUsed, MEMBER.POINT_REFUND, orderId, '兑换退款返还');
      }
    }

    // 拉新：仅全额退且仍是「唯一实付单」时，精确作废当时那张券。
    // 不重置 inviteRewardDone，防止「退款→再付」循环刷券。
    if (!isFullRefund) return;

    // 退还原使用优惠券（全额退）：与未付款取消 releaseUnpaidSideEffects→restoreCoupon 同一套逻辑，
    // 避免「余额退款了但券还占着核销」的吞券。幂等由 updateMany 守卫；只恢复本单占用的这张券，
    // 不动用户在别的订单已核销的券。
    if (order.couponId) {
      await this.prisma.userCoupon.updateMany({
        where: { id: order.couponId, userId: order.userId, status: 2, usedOrderId: order.id },
        data: { status: 1, usedAt: null, usedOrderId: null },
      });
    }

    const buyer = await this.prisma.user.findUnique({ where: { id: order.userId } });
    if (buyer?.invitedBy && buyer.inviteRewardDone && buyer.inviteRewardCouponId) {
      const otherPaid = await this.prisma.order.count({
        where: {
          userId: order.userId,
          id: { not: orderId },
          status: { in: [2, 8] },
          paidAmount: { gt: 0 },
        },
      });
      if (otherPaid === 0) {
        await this.prisma.userCoupon.updateMany({
          where: { id: buyer.inviteRewardCouponId, status: 1 },
          data: { status: 4 },
        });
      }
    }
  }

  /** 退款后按累计实付重算满额档：多出来的未用 3 元券作废，level 只随作废张数回退 */
  private async reconcileMilestoneAfterRefund(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) return;
    // 档位步长与奖励券都跟发放规则走（与 tryMilestoneCoupons 同源）：规则换券/改步长后退款才不会作废错券
    const rule = await this.getGrantRule('milestone');
    const p = this.ruleParams(rule);
    const stepCents = Math.max(1, Number(p.stepCents ?? MEMBER.MILESTONE_STEP_CENTS));
    const targetLevel = Math.floor((user.paidAmountAccum ?? 0) / stepCents);
    let level = user.couponMilestoneLevel ?? 0;
    const excess = level - targetLevel;
    if (excess <= 0) return;

    // 规则停用/换券：按规则当前绑定的券作废（发券来源与作废来源必须同一张券，否则要么作废错券要么漏作废）
    if (!rule?.couponId) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { couponMilestoneLevel: targetLevel },
      });
      return;
    }

    const unused = await this.prisma.userCoupon.findMany({
      where: { userId, couponId: rule.couponId, status: 1 },
      orderBy: { id: 'desc' },
      take: excess,
    });
    let voided = 0;
    for (const uc of unused) {
      await this.prisma.userCoupon.update({
        where: { id: uc.id },
        data: { status: 4 },
      });
      voided += 1;
    }
    // 已核销的券对应档位保留，避免退款后又能重新领同一档
    const newLevel = level - voided;
    await this.prisma.user.update({
      where: { id: userId },
      data: { couponMilestoneLevel: newLevel },
    });
  }

  /** 取消未支付订单时退回已扣积分（兑换单若卡在待付款的极端情况） */
  async restorePointsOnCancel(orderId: number) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order || (order.pointsUsed ?? 0) <= 0) return;
    const restored = await this.prisma.order.updateMany({
      where: { id: orderId, pointsUsed: { gt: 0 } },
      data: { pointsUsed: 0 },
    });
    if (restored.count === 1) {
      await this.addPoints(order.userId, order.pointsUsed, MEMBER.POINT_REFUND, orderId, '取消订单返还积分');
    }
  }

  /** 每天北京时间 0:05：给「3 天后过生日」的会员发 88 折券 */
  async issueBirthdayCoupons() {
    // 规则停用/券停用 = 活动关闭：直接不走人（天级任务，停用后第二天连候选都不到）
    const rule = await this.getGrantRule('birthday');
    if (!rule) return 0;
    const p = this.ruleParams(rule);
    const daysBefore = Math.max(0, Number(p.daysBefore ?? 3));
    const validDays = Math.max(1, Number(p.validDays ?? 7));

    const target = beijingDatePlusDays(daysBefore);
    const mm = target.month;
    const dd = target.day;

    // MySQL MONTH/DAY 按会话时区；连接层已用北京时间，这里再按月日筛
    const users = await this.prisma.$queryRawUnsafe(
      `SELECT id, birthday FROM users WHERE deleted_at IS NULL AND birthday IS NOT NULL
       AND MONTH(birthday) = ? AND DAY(birthday) = ?`,
      mm,
      dd,
    ) as { id: number; birthday: Date | null }[];

    if (!users?.length) return 0;

    const tpl = rule.coupon!;

    const yearStart = beijingYearStart();
    // 有效期：今天 0 点（北京）～ 第 N 天结束；文案与实际一致（生日前 N 天发，可用 validDays 天）
    const validFrom = beijingStartOfDay();
    const validTo = new Date(beijingStartOfDay().getTime() + validDays * 86400000 - 1);

    let n = 0;
    for (const u of users) {
      const existed = await this.prisma.userCoupon.count({
        where: { userId: u.id, couponId: tpl.id, createdAt: { gte: yearStart } },
      });
      if (existed > 0) continue;

      await this.grantCoupon(u.id, tpl.id, validFrom, validTo);
      try {
        await this.prisma.notification.create({
          data: {
            userId: u.id,
            type: 5,
            title: '生日快乐礼到账',
            content: `${tpl.name}已放入卡包，${validDays} 天内可用`,
            link: '/pages/coupons/coupons',
          },
        });
      } catch {}
      n += 1;
    }
    this.logger.log(`birthday coupons issued: ${n} (tz=${BEIJING_TZ}, target=${mm}-${dd})`);
    return n;
  }

  /**
   * 积分 12 个月有效：按流水 FIFO，过期批次扣减余额。
   * 每天北京时间 1:10 跑。
   */
  async expireStalePoints() {
    const cutoff = beijingMonthsAgo(MEMBER.POINTS_VALID_MONTHS);
    const users = await this.prisma.user.findMany({
      where: { points: { gt: 0 }, deletedAt: null },
      select: { id: true, points: true },
    });
    let totalExpired = 0;
    for (const u of users) {
      const logs = await this.prisma.pointLog.findMany({
        where: { userId: u.id },
        orderBy: { id: 'asc' },
        select: { amount: true, createdAt: true, type: true },
      });
      // 正数入账批次；负数按 FIFO 从最早批次扣
      const lots: { remain: number; createdAt: Date }[] = [];
      for (const log of logs) {
        if (log.amount > 0) {
          lots.push({ remain: log.amount, createdAt: log.createdAt });
        } else if (log.amount < 0) {
          let need = -log.amount;
          for (const lot of lots) {
            if (need <= 0) break;
            const take = Math.min(lot.remain, need);
            lot.remain -= take;
            need -= take;
          }
        }
      }
      let toExpire = 0;
      for (const lot of lots) {
        if (lot.remain > 0 && lot.createdAt < cutoff) toExpire += lot.remain;
      }
      toExpire = Math.min(toExpire, u.points ?? 0);
      if (toExpire <= 0) continue;

      // 扣减 + 流水同事务（ΣpointLog==points 恒等式防分叉）：扣不动或流水失败整体回滚
      try {
        await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
          const r = await tx.user.updateMany({
            where: { id: u.id, points: { gte: toExpire } },
            data: { points: { decrement: toExpire } },
          });
          if (r.count !== 1) throw new Error('no-claim');
          await tx.pointLog.create({
            data: {
              userId: u.id,
              amount: -toExpire,
              type: MEMBER.POINT_EXPIRE,
              remark: `积分满 ${MEMBER.POINTS_VALID_MONTHS} 个月过期`,
            },
          });
        });
      } catch (e: any) {
        if (e?.message !== 'no-claim') throw e;
        continue; // 并发下已无足够积分（他处已扣）：跳过，下次扫描再处理
      }
      totalExpired += toExpire;
    }
    if (totalExpired) this.logger.log(`expired points total=${totalExpired}`);
    return totalExpired;
  }

  // ============== 抽奖 ==============
  // 活动配置（单行）；没配过就返回默认关闭
  private async loadLotteryConfig(): Promise<any> {
    let cfg = await this.prisma.lotteryConfig.findFirst();
    if (!cfg) {
      cfg = await this.prisma.lotteryConfig.create({
        data: { enabled: 0, drawCostType: 0, drawCostPoints: 100, chancesOnRegister: 1, chancesPerOrder: 1 },
      });
    }
    return cfg;
  }

  // 参与抽奖的奖池（enabled=1 按权重）
  private async loadLotteryPool(): Promise<any[]> {
    return this.prisma.lotteryPrize.findMany({
      where: { enabled: 1 },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
  }

  // 用户端看到的抽奖信息：活动开关 + 抽奖门槛 + 我的剩余机会 + 奖池(脱敏成展示用)
  async getLottery(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw Errors.authFail();
    const cfg = await this.loadLotteryConfig();
    const prizes = await this.loadLotteryPool();
    return {
      enabled: (cfg.enabled ?? 0) === 1,
      drawCostType: cfg.drawCostType ?? 0,
      drawCostPoints: cfg.drawCostPoints ?? 100,
      chances: user.lotteryChances ?? 0,
      pool: prizes.map((p: any) => ({
        id: p.id,
        name: p.name,
        type: p.type,
        // 展示面值与发奖(grantPrizeTx)同口径：积分给数额；券按 4=免单 5=折扣(折) 1/2=元
        amountText:
          p.type === 1
            ? `${p.pointsAmount ?? 0}`
            : p.couponType === 4
              ? '免单'
              : p.couponType === 5
                ? `${(Number(p.discountRate) * 10).toFixed(1)}折`
                : p.discountCents != null
                  ? `${(p.discountCents / 100).toFixed(0)}元`
                  : '',
        condText:
          p.type === 1
            ? '积分'
            : p.couponType === 4
              ? '整单免单'
              : p.couponType === 5
                ? '全场折扣'
                : p.couponType === 1 && p.thresholdCents
                  ? `满${(p.thresholdCents / 100).toFixed(0)}用`
                  : '无门槛',
      })),
    };
  }

  // 公开状态：入口显隐用（不登录也能知道活动开没开）
  /** 会员玩法开关（公开）：各活动跟券模板启用状态走，小程序未登录时也用来过滤玩法展示 */
  /**
   * 会员玩法卡（公开）：从发放规则 + 券 showInMember 生成，后端下发文案，小程序不再写死。
   * 展示条件 = 规则开 + 奖励券存在且启用且 showInMember=1（积分型规则只看规则开关）。
   */
  async listGameplay() {
    const rules = await this.prisma.grantRule.findMany({ include: { coupon: true } });
    const by = Object.fromEntries(rules.map((r) => [r.scene, r]));
    // 金额→文案：整数元不带小数，非整数元保留真实小数（不能用 toFixed(0)，10550 分会变“106 元”）
    const yuan = (c: number) => String(c / 100);
    const P = (r: any) => (r?.params && typeof r.params === 'object' ? r.params : {}) as any;
    // 玩法卡统一出口：先算自动文案，再让 customTitle/customDesc 覆盖；条件不满足返回 null
    const pick = (r: any, ok: boolean, autoTitle: string, autoDesc: string) => {
      if (!r || r.isActive !== 1 || !ok) return null;
      return { scene: r.scene, title: r.customTitle || autoTitle, desc: r.customDesc || autoDesc };
    };
    const couponShowable = (r: any) => !!r?.coupon && r.coupon.isActive === 1 && r.coupon.showInMember === 1;

    const ms = by['milestone'];
    const msAuto = couponShowable(ms)
      ? (() => {
          const step = yuan(Number(P(ms).stepCents ?? 10000));
          const face = ms.coupon.type === 5 ? `${Math.round(Number(ms.coupon.discountRate ?? 1) * 100)} 折券` : `¥${yuan(ms.coupon.discountCents)} 券`;
          return `累计实付每满 ${step} 元，自动发 ${face}。`;
        })()
      : '';

    const rf = by['referral'];
    const rfAuto = couponShowable(rf)
      ? `邀请好友完成首单，你得 ${rf.coupon.name}（每月上限 ${Number(P(rf).monthlyCap ?? 5)} 张）。`
      : '';

    const bd = by['birthday'];
    const bdAuto = couponShowable(bd)
      ? `填生日后，生日前 ${Number(P(bd).daysBefore ?? 3)} 天自动发 ${bd.coupon.name}，${Number(P(bd).validDays ?? 7)} 天内全场可用（一年一张）。`
      : '';

    const rg = by['register'];
    const rgAuto = rg?.rewardType === 2 && (rg.pointsAmount ?? 0) > 0
      ? `注册即送 ${rg.pointsAmount} 积分，积分能兑换指定饮品。`
      : couponShowable(rg) ? `注册即送 ${rg.coupon.name}。` : '';

    const cp = by['consume_points'];
    const cpAuto = cp?.rewardType === 2 && (cp.pointsAmount ?? 0) > 0
      ? `实付 ${yuan(Number(P(cp).centsPerPoint ?? 100))} 元 = ${cp.pointsAmount} 积分，积分能在「积分商城」兑换指定饮品。`
      : '';

    const rc = by['recharge'];
    const rcAuto = couponShowable(rc)
      ? '在线充值到余额，点单可用余额支付；储值活动期间充值还有赠券（见上方活动卡）。'
      : '';

    const list = [
      pick(ms, !!msAuto, '满额送券', msAuto),
      pick(rf, !!rfAuto, '老带新返券', rfAuto),
      pick(bd, !!bdAuto, '生日礼', bdAuto),
      pick(rg, !!rgAuto, '注册礼', rgAuto),
      pick(cp, !!cpAuto, '攒积分换好喝', cpAuto),
      pick(rc, !!rcAuto, '余额储值', rcAuto),
    ].filter(Boolean) as { scene: string; title: string; desc: string }[];
    return { gameplay: list.sort((a, b) => (by[a.scene].sortOrder ?? 0) - (by[b.scene].sortOrder ?? 0)) };
  }

  async getLotteryStatus() {
    const cfg = await this.loadLotteryConfig();
    const prizes = await this.loadLotteryPool();
    return {
      enabled: (cfg.enabled ?? 0) === 1,
      drawCostType: cfg.drawCostType ?? 0,
      drawCostPoints: cfg.drawCostPoints ?? 100,
      poolCount: prizes.length,
    };
  }

  // 抽一次：校验开关/次数或积分 → 加权随机 → 发奖
  async drawLottery(userId: number) {
    const cfg = await this.loadLotteryConfig();
    if ((cfg.enabled ?? 0) !== 1) throw Errors.paramInvalid('活动已结束');
    const prizes = await this.loadLotteryPool();
    // weight 语义 = “中奖百分比”（管理端限定 1-100 整数、启用合计 ≤100）：
    // 权重和 <100 的部分 = 落空（谢谢参与）带；≥100 无落空。与 doDraw 的“按占比必中”旧口径对齐收口。
    const winWeight = prizes.reduce((s: number, p: any) => s + (Number(p.weight) || 0), 0);
    if (!prizes.length || winWeight <= 0) throw Errors.paramInvalid('奖池还没准备好，晚点再来试试吧');
    const drawWeight = winWeight + Math.max(0, 100 - winWeight);

    const costType = cfg.drawCostType ?? 0;
    const costPoints = cfg.drawCostPoints ?? 100;
    // 后端裸奔防御：积分抽奖消耗必须为正整数（负数会让 points.decrement(-n) 变成加积分）
    if (costType === 1 && (!Number.isInteger(costPoints) || costPoints < 1)) {
      throw Errors.paramInvalid('抽奖配置有误：单次消耗积分需为 ≥1 的整数');
    }

    const prize = await this.doDraw(userId, costType, costPoints, prizes, drawWeight);
    return prize;
  }

  private async doDraw(userId: number, costType: number, costPoints: number, prizes: any[], totalWeight: number) {
    // 权重按比例随机：每个奖品中奖概率 = weight / 总权重（权重和不受 100 限制，配多少都不出错）
    let r = Math.random() * totalWeight;
    let picked: any = null;
    for (const p of prizes) {
      const w = Number(p.weight) || 0;
      if (r < w) { picked = p; break; }
      r -= w;
    }

    let result: any;
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      if (costType === 1) {
        const c = await tx.user.updateMany({ where: { id: userId, points: { gte: costPoints } }, data: { points: { decrement: costPoints } } });
        if (c.count !== 1) throw Errors.paramInvalid('积分不足');
        await tx.pointLog.create({ data: { userId, amount: -costPoints, type: MEMBER.POINT_LOTTERY_COST, remark: '抽奖消耗' } });
      } else {
        const c = await tx.user.updateMany({ where: { id: userId, lotteryChances: { gt: 0 } }, data: { lotteryChances: { decrement: 1 } } });
        if (c.count !== 1) throw Errors.paramInvalid('抽奖机会用完啦');
      }
      result = picked
        ? await this.grantPrizeTx(tx, userId, picked)
        : { kind: 'miss', name: '谢谢参与' };
    });
    return result;
  }

  // 发奖（在事务内执行）；券走 ensureCouponTemplate 同款按名复用，积分直接加
  private async grantPrizeTx(tx: Prisma.TransactionClient, userId: number, p: any): Promise<any> {
    if (p.type === 1) {
      const amt = p.pointsAmount ?? 0;
      if (amt > 0) {
        await tx.user.update({ where: { id: userId }, data: { points: { increment: amt } } });
        await tx.pointLog.create({ data: { userId, amount: amt, type: MEMBER.POINT_LOTTERY_WIN, remark: `抽奖中奖：${p.name}` } });
      }
      return { kind: 'points', name: p.name, pointsAmount: amt };
    }
    // 券奖品：按名找模板或建，再发一张给用户
    let coupon = await tx.coupon.findFirst({ where: { name: p.couponName || p.name } });
    if (!coupon) {
      coupon = await tx.coupon.create({
        data: {
          name: p.couponName || p.name,
          type: p.couponType ?? 2,
          thresholdCents: p.thresholdCents ?? null,
          discountCents: p.discountCents ?? 0,
          discountRate: p.discountRate ?? null,
          validDays: p.validDays ?? 30,
          perUserLimit: 99,
          sponsor: 1,
          isActive: 1,
        },
      });
    }
    const validTo = new Date(Date.now() + (p.validDays ?? 30) * 86400000);
    await tx.userCoupon.create({ data: { userId, couponId: coupon.id, status: 1, validFrom: new Date(), validTo } });
    // 展示文案：积分奖品/免单/满减/无门槛/折扣
    const ct = p.couponType ?? 2;
    const amtText =
      ct === 4
        ? '免单'
        : ct === 5
          ? `${(Number(p.discountRate) * 10).toFixed(1)}折`
          : `${((p.discountCents ?? 0) / 100).toFixed(0)}元`;
    const condText =
      ct === 4
        ? '整单免单'
        : ct === 5
          ? '全场折扣'
          : ct === 1 && p.thresholdCents
            ? `满${((p.thresholdCents ?? 0) / 100).toFixed(0)}可用`
            : '无门槛';
    return {
      kind: 'coupon',
      name: p.name,
      couponId: coupon.id,
      isFree: ct === 4,
      amountText: amtText,
      condText,
    };
  }

  // 注册送抽奖机会
  async grantRegisterLotteryChances(userId: number) {
    const cfg = await this.loadLotteryConfig();
    const n = cfg.chancesOnRegister ?? 0;
    if (n > 0) await this.prisma.user.update({ where: { id: userId }, data: { lotteryChances: { increment: n } } });
  }

  // 支付成功送抽奖机会
  async grantOrderLotteryChances(userId: number) {
    const cfg = await this.loadLotteryConfig();
    const n = cfg.chancesPerOrder ?? 0;
    if (n > 0) await this.prisma.user.update({ where: { id: userId }, data: { lotteryChances: { increment: n } } });
  }
}
