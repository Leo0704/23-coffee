import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';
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
import { MEMBER } from './membership.constants';

@Injectable()
export class MembershipService {
  private readonly logger = new Logger('Membership');

  constructor(private prisma: PrismaService) {}

  // ─────── 公共守卫原语（阶段三-13 收敛）─────
  //
  // 本文件内 9 处「条件 updateMany + 校验 count!==1」与 4 处「插唯一键捕 P2002」
  // 是同一套并发防护的重复手写。散写的问题：新增权益漏写一种兑底不会有提示。
  // 收敛成两个原语，后续新增一律走它们；存量逐步迁移，迁移一处删一处手写。
  //
  // guardedClaim：条件更新抢不到（count!==1）→ 抛 BizError 或返回 fallback。
  //   语义 = 「抢占失败」：并发下别人已抢到 / 资源不足，调用方决定是报错还是静默降级。
  // insertIdempotent：唯一键冲突（P2002）→ 视为「别人已插入」，返回 fallback。
  //   语义 = 「幂等让位」：账本型插入（GrantLog/抽奖次数）并发双写的让步方。

  /** 条件更新抢占：db 是 prisma 或事务客户端；where/data 原样透传。 */
  private async guardedClaim(
    model: { updateMany(args: { where: any; data: any }): Promise<{ count: number }> },
    args: { where: any; data: any },
    onMiss: () => never,
  ): Promise<void> {
    const r = await model.updateMany(args);
    if (r.count !== 1) onMiss(); // 报错形态：抢占失败必抛 BizError，静默降级形态不用本原语
  }

  /** 唯一键幂等插入：成功返回插入行，冲突返回 onConflict()，其余异常原样上抛。 */
  private async insertIdempotent<T>(insert: () => Promise<T>, onConflict: () => T): Promise<T> {
    try {
      return await insert();
    } catch (e: any) {
      if (e?.code === 'P2002') return onConflict();
      throw e;
    }
  }

  /** 是否暂停发营销券（熔断开关，可用环境变量临时打开） */
  isPromoFrozen(): boolean {
    return process.env.MEMBER_PROMO_FROZEN === '1';
  }

  async getSummary(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BizError(ErrorCode.MEMBER_NOT_FOUND);
    const points = user.points ?? 0;
    // 进度文案跟发放规则走：milestone 规则停用就不展示「还差 ¥X」，不宣传不发的事
    const msRule = await this.getGrantRule('milestone');
    const msParams = this.ruleParams(msRule);
    const msStep = Math.max(1, Number(msParams.stepCents ?? MEMBER.MILESTONE_STEP_CENTS));
    // 口径与发券一致：常青用终身累计；活动窗用窗内累计（窗 key 不匹配说明用户没参与过当前窗）
    const msWin = this.ruleWindow(msRule);
    const msAccum = msWin && user.milestoneWindowKey === msWin.key
      ? (user.milestoneWindowAccum ?? 0)
      : (msWin ? 0 : (user.paidAmountAccum ?? 0));
    const msNextAt = (Math.floor(msAccum / msStep) + 1) * msStep;
    const toNextCouponCents = msRule ? Math.max(0, msNextAt - msAccum) : 0;
    // 本月拉新得券进度（只读）：数发放账本，不数手里的券
    const rfRule = await this.getGrantRule('referral');
    const inviteMonthCount = rfRule ? await this.countGrantedThisMonth(userId, 0, 'referral') : 0;
    const rfParams = this.ruleParams(rfRule);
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
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday)) throw new BizError(ErrorCode.VALIDATION_ERROR, '生日格式应为 YYYY-MM-DD');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BizError(ErrorCode.MEMBER_NOT_FOUND);

    // 防「临近生日才填写」薅当次 88 折（按北京日历）
    const parts = birthday.split('-').map(Number);
    const yy = parts[0];
    const mm = parts[1];
    const dd = parts[2];
    const probe = new Date(Date.UTC(yy, mm - 1, dd));
    if (probe.getUTCFullYear() !== yy || probe.getUTCMonth() !== mm - 1 || probe.getUTCDate() !== dd) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '生日日期不存在');
    }
    const { year } = beijingYmd();
    let diffDays = beijingDiffCalendarDays({ year, month: mm, day: dd });
    if (diffDays < 0) {
      diffDays = beijingDiffCalendarDays({ year: year + 1, month: mm, day: dd });
    }
    if (diffDays >= 0 && diffDays <= 3) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '生日前 3 天内不可设置/修改，请过后再填');
    }

    // 存成 UTC 日期，避免时区把「日」弄偏
    const birthdayDate = probe;
    const data: any = {};
    if (!user.birthday) {
      data.birthday = birthdayDate;
    } else if ((user.birthdayModifyCount ?? 0) >= 1) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '生日只能修改一次');
    } else {
      data.birthday = birthdayDate;
      data.birthdayModifyCount = (user.birthdayModifyCount ?? 0) + 1;
    }
    await this.prisma.user.update({ where: { id: userId }, data });
    return this.getSummary(userId);
  }

  /** 注册礼 + 可选邀请绑定（仅新用户调用一次；登录兜底可补发，账本幂等） */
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
    // 注册礼幂等（含老数据）：账本有注册礼/注册次数的任一笔 = 已发过；老号只记积分流水也算已发。
    // 首次注册发放失败（DB 抖动）的号没有账本，会在下次登录时由 auth 兜底补发
    const hasLog = await this.prisma.grantLog.findFirst({
      where: { userId, source: 'register' },
      select: { id: true },
    });
    const legacy = await this.prisma.pointLog.count({
      where: { userId, type: MEMBER.POINT_REGISTER },
    });
    if (hasLog || legacy > 0) return; // 每次登录幂等补发：有过注册礼就跳过
    // 注册礼：读 register 规则（规则停用/窗外 = 不送；送积分/发券由 rewardType 决定）
    const rule = await this.getGrantRule('register');
    if (rule) {
      if (rule.rewardType === 2 && (rule.pointsAmount ?? 0) > 0) {
        await this.prisma.$transaction((tx) =>
          this.grantReward(tx, {
            source: 'register', userId,
            eventKey: `register:${userId}:points`,
            pointsAmount: rule.pointsAmount!, pointLogType: MEMBER.POINT_REGISTER,
            remark: '注册礼',
          }),
        );
      } else if (rule.rewardType === 1 && rule.couponId) {
        await this.prisma.$transaction((tx) =>
          this.grantReward(tx, {
            source: 'register', userId,
            eventKey: `register:${userId}:coupon`,
            couponId: rule.couponId, remark: '注册礼',
          }),
        );
      }
    }
    // 注册送抽奖机会（读抽奖配置）；账本幂等（eventKey register:chances）
    await this.grantRegisterLotteryChances(userId); // 抽奖关闭时内部直接 return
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
      // 抢占失败 = 余额不足（条件更新语义），走公共守卫
      await this.guardedClaim(tx.user, {
        where: { id: userId, points: { gte: amount } },
        data: { points: { decrement: amount } },
      }, () => { throw new BizError(ErrorCode.POINTS_INSUFFICIENT); });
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
    await this.guardedClaim(db.user, {
      where: { id: userId, balance: { gte: amount } },
      data: { balance: { decrement: amount } },
    }, () => { throw new BizError(ErrorCode.BALANCE_INSUFFICIENT); });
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

  private async countGrantedThisMonth(userId: number, _couponId?: number, source = 'milestone') {
    const { from } = beijingMonthRange();
    return this.countBySourceSince(userId, source, from);
  }

  /** 支付成功后：加积分、满额券、拉新券、抽奖次数。每步可单独重试，不重复发。 */
  async onOrderPaid(orderId: number) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order || order.status < 2) return;
    if (order.memberSettled === 1) return;
    // 积分兑换单：扣的是积分，不当消费返分/满额/老带新
    if (order.redeemItemId) {
      await this.prisma.order.updateMany({ where: { id: orderId, memberSettled: 0 }, data: { memberSettled: 1 } });
      return;
    }

    const paidCents = order.paidAmount ?? order.finalAmount ?? 0;
    // 玩法时间窗以“支付发生时刻”判定（补跑 job 也不误判）；兜底用 createdAt
    const evtAt = order.payTime ?? order.createdAt ?? new Date();
    // 消费返积分比例：读 consume_points 规则（centsPerPoint 多少分=1分；规则停用/窗外 = 不返分）
    const cpRule = await this.getGrantRule('consume_points', evtAt);
    const cpParams = this.ruleParams(cpRule);
    const centsPerPoint = Math.max(1, Number(cpParams.centsPerPoint ?? 100));
    const earnPoints = cpRule && cpRule.rewardType === 2 && (cpRule.pointsAmount ?? 0) > 0
      ? Math.floor((paidCents / centsPerPoint) * cpRule.pointsAmount!) // 默认 100 分 = 1 分
      : 0;

    // 幂等抢占：只有尚未记过 earned 的订单才能发分，防回调/并发双发（账本 eventKey 二道闸）
    if (earnPoints > 0) {
      const claimed = await this.prisma.order.updateMany({
        where: { id: orderId, pointsEarned: 0 },
        data: { pointsEarned: earnPoints },
      });
      if (claimed.count === 1) {
        try {
          await this.prisma.$transaction((tx) =>
            this.grantReward(tx, {
              source: 'consume_points', userId: order.userId, orderId,
              eventKey: `consume_points:${orderId}`,
              pointsAmount: earnPoints, pointLogType: MEMBER.POINT_ORDER,
              remark: `订单${order.orderNo}`,
            }),
          );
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
        await this.tryMilestoneCoupons(order.userId, paidCents, evtAt, orderId);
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
          await this.grantOrderLotteryChances(order.userId, orderId);
        } catch (e) {
          await this.prisma.order.updateMany({
            where: { id: orderId, lotteryGranted: 1 },
            data: { lotteryGranted: 0 },
          });
          throw e;
        }
      }
    }

    await this.tryReferralReward(order.userId, orderId, paidCents, evtAt);

    await this.prisma.order.updateMany({
      where: { id: orderId, memberSettled: 0 },
      data: { memberSettled: 1 },
    });
  }

  /**
   * 读自动发放规则（grant_rules）。所有“系统自动发券/送积分”的开关、奖励内容、触发参数都从这来，
   * 代码只认事件不认券名。规则停用/券停用 → 不发（只记累计/跳过，不报错）。
   */
  private async getGrantRule(scene: string, t: Date = new Date()) {
    const rule = await this.prisma.grantRule.findUnique({ where: { scene }, include: { coupon: true } });
    if (!rule || rule.isActive !== 1) return null;
    // 时间窗：空=长期；窗外 = 活动未开（不发放）
    if (!this.ruleActiveAt(rule, t)) return null;
    if (rule.rewardType === 1 && (!rule.couponId || !rule.coupon || rule.coupon.isActive !== 1)) return null;
    return rule;
  }

  private ruleParams(rule: any): any {
    return (rule?.params && typeof rule.params === 'object' && !Array.isArray(rule.params)) ? rule.params : {};
  }

  /** 规则时间窗结构：startAt/endAt 都空 = 无窗（长期） */
  private ruleWindow(rule: any): { key: string; startAt: Date | null; endAt: Date | null } | null {
    const s = rule?.startAt ?? null;
    const e = rule?.endAt ?? null;
    if (!s && !e) return null;
    // 窗标识只看 startAt：店主延长 endAt（改日期）不应清掉用户已攒的窗内进度；换 startAt = 新活动才重置
    return { key: s ? String(s.getTime()) : 'open', startAt: s, endAt: e };
  }

  /** t 时刻是否落在规则窗内（无窗恒真） */
  private inWindow(win: { key: string; startAt: Date | null; endAt: Date | null } | null, t: Date): boolean {
    if (!win) return true;
    if (win.startAt && t.getTime() < win.startAt.getTime()) return false;
    if (win.endAt && t.getTime() > win.endAt.getTime()) return false;
    return true;
  }

  /** 规则此刻是否有效：启用 + 在时间窗内（启停与时间窗互相独立） */
  private ruleActiveAt(rule: any, t: Date = new Date()): boolean {
    if (!rule || rule.isActive !== 1) return false;
    return this.inWindow(this.ruleWindow(rule), t);
  }

  /**
   * 统一发奖（账本化）：发一种奖励（券/积分/抽奖次数）+ 写一条发放账。必须在事务内调用。
   * 幂等：eventKey 已存在（或并发撞唯一键）→ 已发过，跳过不重发。
   * 券不可用（模板缺失/停用）→ 不发不抛错（对齐充值“钱照到账、券不发”），积分/次数正常发。
   */
  async grantReward(
    tx: Prisma.TransactionClient,
    opts: {
      source: string; // milestone/referral/birthday/register/consume_points/lottery_chances/lottery_prize/recharge_gift/manual
      userId: number;
      eventKey?: string | null;
      orderId?: number | null;
      rechargeId?: number | null;
      couponId?: number | null; // 发券
      validFrom?: Date;
      validTo?: Date;
      pointsAmount?: number | null; // 发积分（须给 pointLogType）
      pointLogType?: number | null;
      chancesAmount?: number | null; // 送抽奖次数
      remark?: string | null;
      notify?: { type: number; title: string; content: string; link?: string } | null;
    },
  ): Promise<{ created: boolean; userCouponId?: number | null }> {
    const { source, userId, orderId = null, rechargeId = null } = opts;
    const remark = opts.remark ?? null;
    // 幂等闸门：先查后插 + 唯一键兜底（并发时先插入者成功，后者抛 P2002 回滚跳过）
    const already = async (): Promise<boolean> => {
      if (!opts.eventKey) return false;
      const ex = await tx.grantLog.findUnique({ where: { eventKey: opts.eventKey } });
      return !!ex;
    };
    if (await already()) return { created: false };

    // 发券：先过配额闸门，再写账本抢占（eventKey 唯一，撞车=已发过，无任何副作用直接跳过），最后发券回填 userCouponId。
    if (opts.couponId) {
      const coupon = await tx.coupon.findUnique({ where: { id: opts.couponId } });
      if (!coupon || coupon.isActive !== 1) {
        this.logger.warn(`grant skipped: coupon ${opts.couponId} missing/inactive (source=${source}, user=${userId})`);
        return { created: false };
      }
      // 配额闸门：与后台手动发券（membership.admin.service.issueCoupon）同一口径。
      // 补这个函数的原因：它是所有**自动**发奖路径（抽奖/里程碑/老带新/生日/注册/充值赠）的唯一收口，
      // 此前只校验 isActive，于是限量券在这里能被无限发：后台显示的「剩余 N 张」是假账。
      // 检查顺序不能倒：先校验限领、再扣总量——反过来会在限领不通过时白扣一份总量配额。
      if (coupon.perUserLimit) {
        // 只数「手里还有效、还没用」的券。
        // 原来用 status: { not: 4 }，会把「已用(status=2)」和「已过期但仍是 status=1」的券
        // 都算成持有 —— 而全项目没有任何地方把过期券改成失效状态，于是 perUserLimit 实际变成
        // 终身封顶：生日券（limit=1、有效期 7 天）第二年永远发不出来；满额券（limit=2）第 3 档起
        // 永远发不出来。eventKey 账本已经保证「同一事件只发一次」，这里的语义应当是
        // 「同时最多持有 N 张仍在有效期内的未用券」。
        const held = await tx.userCoupon.count({
          where: { userId, couponId: coupon.id, status: 1, validTo: { gte: new Date() } },
        });
        if (held >= coupon.perUserLimit) {
          this.logger.warn(
            `grant skipped: per-user limit (coupon=${coupon.id} user=${userId} held=${held}/${coupon.perUserLimit} source=${source})`,
          );
          return { created: false };
        }
      }
      // remaining === null 是显式的「不限量」约定（建券时 totalQuota 不填即 null），不是漏配。
      // 先判模板活动截止（expiresAt）：原来只有后台手动发券看它，满额/拉新/生日/注册/抽奖/
      // 充值赠六条自动路径都不看 —— 活动到期后仍会发出新的长期券，且过期后继续被核销。
      // 必须是纯读判定、不写任何东西：写在账本之后 return 会把 eventKey 占掉，
      // 让这一份奖励永远发不出来。
      if (coupon.expiresAt && coupon.expiresAt <= new Date()) {
        this.logger.warn(`grant skipped: coupon ${coupon.id} template expired (source=${source}, user=${userId})`);
        return { created: false };
      }
      // 顺序：先抢幂等账本（eventKey），再扣总量配额。
      // 反过来（先扣配额再抢账本）的后果：并发撞车时插入失败、配额却已经被扣掉了，
      // 后台看到的「剩余 N 张」是假账（发出去的券数量少于扣掉的配额）。
      // insertIdempotent 需要回传插入行（后续回填 userCouponId），所以用带返回值的形态。
      const logRow = await this.insertIdempotent<{ id: number } | null>(
        async () =>
          (await tx.grantLog.create({
            data: {
              source, userId, orderId, rechargeId,
              eventKey: opts.eventKey ?? null,
              rewardType: 1, couponId: coupon.id,
              remark,
            },
          })) as { id: number },
        () => null,
      );
      if (!logRow) return { created: false }; // 并发已发过（对方已插入），此时还没动配额
      if (coupon.remaining != null) {
        const left = await tx.coupon.updateMany({
          where: { id: coupon.id, remaining: { gt: 0 } },
          data: { remaining: { decrement: 1 } },
        });
        if (left.count !== 1) {
          // 配额已抢光：把刚插入的账本行撤掉，否则 eventKey 被占住，
          // 这份奖励（这一档）以后再也不会被发放。
          await tx.grantLog.delete({ where: { id: logRow.id } });
          this.logger.warn(`grant skipped: coupon ${coupon.id} quota exhausted (source=${source}, user=${userId})`);
          return { created: false };
        }
      }
      const now = opts.validFrom ?? new Date();
      let validTo = opts.validTo ?? new Date(now.getTime() + (coupon.validDays || 30) * 86400000);
      // 券模板的活动截止（expiresAt）也管住自动路径发出的券：不能发出「比活动活得还久」的券
      if (coupon.expiresAt && coupon.expiresAt < validTo) validTo = coupon.expiresAt;
      const uc = await tx.userCoupon.create({
        data: { userId, couponId: coupon.id, status: 1, validFrom: now, validTo },
      });
      await tx.grantLog.update({ where: { id: logRow.id }, data: { userCouponId: uc.id } });
      if (opts.notify) {
        await tx.notification.create({
          data: {
            userId, type: opts.notify.type, title: opts.notify.title,
            content: opts.notify.content, link: opts.notify.link ?? null, relatedId: uc.id,
          },
        });
      }
      return { created: true, userCouponId: uc.id };
    }

    // 发积分
    if (opts.pointsAmount && opts.pointsAmount > 0) {
      // 幂等账本插入必须接住返回值：P2002 只回滚「这一条 insert」、事务会继续提交，
      // 不 return 就会把积分再加一遍（并发登录 / 回调重放 → 注册礼双发）。
      const pointsLog = await this.insertIdempotent<{ id: number } | null>(
        async () =>
          (await tx.grantLog.create({
            data: {
              source, userId, orderId, rechargeId,
              eventKey: opts.eventKey ?? null,
              rewardType: 2, pointsAmount: opts.pointsAmount, remark,
            },
          })) as { id: number },
        () => null,
      );
      if (!pointsLog) return { created: false }; // 并发已发过（对方已插入）
      await tx.user.update({ where: { id: userId }, data: { points: { increment: opts.pointsAmount } } });
      await tx.pointLog.create({
        data: {
          userId, amount: opts.pointsAmount, type: opts.pointLogType ?? 0,
          orderId, remark: remark ?? undefined,
        },
      });
      if (opts.notify) {
        await tx.notification.create({
          data: { userId, type: opts.notify.type, title: opts.notify.title, content: opts.notify.content, link: opts.notify.link ?? null },
        });
      }
      return { created: true };
    }

    // 送抽奖次数
    if (opts.chancesAmount && opts.chancesAmount > 0) {
      // 同上：撞 eventKey 时必须直接返回，不能把抽奖次数再加一遍
      const chancesLog = await this.insertIdempotent<{ id: number } | null>(
        async () =>
          (await tx.grantLog.create({
            data: {
              source, userId, orderId, rechargeId,
              eventKey: opts.eventKey ?? null,
              rewardType: 3, chancesAmount: opts.chancesAmount, remark,
            },
          })) as { id: number },
        () => null,
      );
      if (!chancesLog) return { created: false }; // 并发已发过（对方已插入）
      await tx.user.update({ where: { id: userId }, data: { lotteryChances: { increment: opts.chancesAmount } } });
      return { created: true };
    }

    return { created: false };
  }

  /** 频控计数：数发放账本（某 source 某用户自 since 起的发放次数），不数用户手里的券 */
  private async countBySourceSince(userId: number, source: string, since: Date): Promise<number> {
    return this.prisma.grantLog.count({
      where: { userId, source, createdAt: { gte: since } },
    });
  }

  /**
   * 满额礼（发券）：读 milestone 规则。总累计 paidAmountAccum 永远先加（规则停用/窗外也加，退款对账不断档）。
   * 常青（无时间窗）：按终身累计补档（与“规则停用后重开自动补档”的既有行为一致）；
   * 活动窗（配了 startAt/endAt）：只按「窗内实付」兑券——开窗不把窗外累计一次兑成券，换 startAt = 新活动、窗进度清零。
   * 行锁事务：档位推进/发券/落库串行化，杜绝两笔支付并发时同档双发。
   */
  private async tryMilestoneCoupons(userId: number, paidCents: number, paidAt: Date, orderId: number) {
    if (this.isPromoFrozen() || paidCents <= 0) return;
    const rule = await this.prisma.grantRule.findUnique({ where: { scene: 'milestone' }, include: { coupon: true } });
    const p = this.ruleParams(rule);
    const stepCents = Math.max(1, Number(p.stepCents ?? MEMBER.MILESTONE_STEP_CENTS));
    const monthlyCap = Math.max(0, Number(p.monthlyCap ?? MEMBER.MILESTONE_MONTHLY_CAP));
    const validDays = rule?.coupon?.validDays ?? MEMBER.COUPON_VALID_DAYS;

    // 总累计先原子累加（此后不再抛错，避免调用方回滚标记导致同一笔实付被加两次）
    await this.prisma.user.update({
      where: { id: userId },
      data: { paidAmountAccum: { increment: paidCents } },
    });

    // 满额玩法只发券：规则停用 / 券不可用 = 只记累计不补档（重开后按常青口径自动补）
    if (!rule || rule.isActive !== 1 || rule.rewardType !== 1 || !rule.couponId || !rule.coupon || rule.coupon.isActive !== 1) return;

    const win = this.ruleWindow(rule);
    // 活动窗：这笔实付发生在窗外 → 只累计，不进窗、不兑券
    if (win && !this.inWindow(win, paidAt)) return;

    try {
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const rows: any = await tx.$queryRaw`SELECT coupon_milestone_level AS lvl, paid_amount_accum AS accum, milestone_window_key AS wkey, milestone_window_accum AS wacc, milestone_window_level AS wlvl FROM users WHERE id = ${userId} FOR UPDATE`;
        const row = rows?.[0];
        if (!row) return;
        const now = new Date();
        const monthCount = await this.countGrantedThisMonth(userId, 0, 'milestone');
        const validTo = new Date(now.getTime() + validDays * 86400000);

        if (!win) {
          // —— 常青：终身累计口径（停用期/窗外攒的累计，重开/开窗后按此补档）——
          const level = Number(row.lvl ?? 0);
          const targetLevel = Math.floor(Number(row.accum ?? 0) / stepCents);
          const toGrant = Math.min(targetLevel - level, monthlyCap - monthCount);
          if (toGrant <= 0) return;
          // 档位只按「真正发出去的券」推进：发不出来（每人限领已满 / 券总量用尽）就停在当前档，
          // 等下次满足条件再补。原来无条件推进，而这一档的 eventKey 此后再也不会被重发
          // —— 等于该档永久作废、顾客这笔钱白花。
          let granted = 0;
          for (let i = 0; i < toGrant; i++) {
            const lvl = level + granted + 1;
            const res = await this.grantReward(tx, {
              source: 'milestone', userId, orderId,
              eventKey: `ms:${userId}:l:${lvl}`,
              couponId: rule.couponId!, validFrom: now, validTo, remark: `满额第${lvl}档`,
            });
            if (!res.created) break;
            granted += 1;
          }
          if (granted > 0) {
            await tx.user.update({ where: { id: userId }, data: { couponMilestoneLevel: level + granted } });
          }
          return;
        }

        // —— 活动窗：窗内累计口径。窗 key 变了 = 店主换了活动（改 startAt），窗进度清零重来 ——
        const key = win.key;
        let wacc = Number(row.wacc ?? 0);
        if (row.wkey !== key) {
          await tx.user.update({ where: { id: userId }, data: { milestoneWindowKey: key, milestoneWindowAccum: 0, milestoneWindowLevel: 0 } });
          wacc = 0;
        }
        const level = Number(row.wkey === key ? row.wlvl ?? 0 : 0);
        await tx.user.update({ where: { id: userId }, data: { milestoneWindowAccum: { increment: paidCents } } });
        const targetLevel = Math.floor((wacc + paidCents) / stepCents);
        const toGrant = Math.min(targetLevel - level, monthlyCap - monthCount);
        if (toGrant <= 0) return;
        // 同常青口径：只按真正发出去的券推进窗内档位
        let granted = 0;
        for (let i = 0; i < toGrant; i++) {
          const lvl = level + granted + 1;
          const res = await this.grantReward(tx, {
            source: 'milestone', userId, orderId,
            eventKey: `ms:${userId}:${key}:${lvl}`,
            couponId: rule.couponId!, validFrom: now, validTo, remark: `满额第${lvl}档`,
          });
          if (!res.created) break;
          granted += 1;
        }
        if (granted > 0) {
          await tx.user.update({ where: { id: userId }, data: { milestoneWindowLevel: level + granted } });
        }
      });
    } catch (e: any) {
      this.logger.error(`milestone coupons user ${userId}: ${e?.message || e}`);
    }
  }

  private async tryReferralReward(buyerId: number, orderId: number, paidCents: number, paidAt: Date) {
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

    const rule = await this.getGrantRule('referral', paidAt); // 停用/窗外 = 活动关闭，不发
    if (!rule) return;
    const p = this.ruleParams(rule);
    const monthlyCap = Math.max(0, Number(p.monthlyCap ?? MEMBER.REFERRAL_MONTHLY_CAP));
    // 邀请人月上限先判、后置 done：cap 满时不发券也不置标记（顺延），
    // 待 cap 释放后（下月）被邀请人再下任一实付单时补发，奖励不再被吞。上限数账本（source=referral）
    const monthCount = await this.countGrantedThisMonth(buyer.invitedBy, 0, 'referral');
    if (monthCount >= monthlyCap) return;

    // 先发券、发出去**之后**才置 done。反过来（先置 done 再发券）时，若券配额已用尽或
    // 邀请人达到限领，grantReward 返回 created:false 而 done 已被烧掉，且没有任何补发入口
    // —— 邀请人应得的券永久丢失。并发安全由 grantReward 的 eventKey（按买家唯一）保证：
    // 同一买家多笔并发只有一笔能插入账本，另一笔拿 created:false 直接返回。
    const res = await this.prisma.$transaction((tx) =>
      this.grantReward(tx, {
        source: 'referral',
        userId: buyer.invitedBy, orderId,
        eventKey: `referral:u${buyer.invitedBy}:b${buyerId}`,
        couponId: rule.couponId!, remark: '老带新奖励',
      }),
    );
    if (!res.created) return; // 没发出去（总量/限领/模板过期）→ done 保持 0，下次实付单还能补
    {
      // 置 done + 记录发的是哪张券（供退款作废）。抢不到 = 并发的那一笔已处理。
      await this.prisma.user.updateMany({
        where: { id: buyerId, inviteRewardDone: 0 },
        data: { inviteRewardDone: 1, ...(res.userCouponId ? { inviteRewardCouponId: res.userCouponId } : {}) },
      });
      if (res.userCouponId) {
        try {
          await this.prisma.notification.create({
            data: {
              userId: buyer.invitedBy,
              type: 5,
              title: '老带新奖励到账',
              content: '好友完成首单，奖励券已放入卡包',
              link: '/pages/coupons/coupons',
              relatedId: res.userCouponId,
            },
          });
        } catch {}
      }
    }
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

    // 本单消费返积分：只按账本撤（该单 grant_logs 里发过分才算发过，不靠标志位猜）。
    // pointsEarned 字段仅保留为“防回调双发”的幂等抢占：扣回只做一次（清零后不再重复扣）。
    const cpLog = await this.prisma.grantLog.findFirst({
      where: { orderId, source: 'consume_points' },
      select: { pointsAmount: true },
    });
    const loggedPoints = cpLog?.pointsAmount ?? 0;
    if (loggedPoints > 0) {
      // 部分退：按退款比例扣回；全额退：扣回本单全部已发积分
      const pointsToClaw = isFullRefund
        ? loggedPoints
        : Math.min(loggedPoints, Math.floor((loggedPoints * refundCents) / paid));
      const claimed = await this.prisma.order.updateMany({
        where: { id: orderId, pointsEarned: { gt: 0 } },
        data: { pointsEarned: Math.max(0, (order.pointsEarned ?? 0) - pointsToClaw) },
      });
      if (claimed.count === 1 && pointsToClaw > 0) {
        // 扣回与流水同事务，账不分叉；先读用户再带条件原子扣减：
        // 原来在事务外读 user.points 再用无条件 decrement，与并发兑换竞态时能把 points 扣成负数。
        await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
          const u = await tx.user.findUnique({ where: { id: order.userId }, select: { points: true } });
          const deduct = Math.min(u?.points ?? 0, pointsToClaw);
          if (deduct <= 0) return;
          const r = await tx.user.updateMany({
            where: { id: order.userId, points: { gte: deduct } },
            data: { points: { decrement: deduct } },
          });
          if (r.count !== 1) return; // 并发把余额花掉了：本轮不扣（余额永不为负），流水也不落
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
        // 满额活动窗模式下，若该单是窗内支付：窗内累计一并回退
        await this.rollbackMilestoneWindowAccum(order, back);
        // 满额档位回退：作废多出来的「未使用」满额券，已核销的不追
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

  /** 满额活动窗模式下：该单支付若在当前窗内且窗进度未被换活动重置，窗内累计一并回退（档位由 reconcile 重算） */
  private async rollbackMilestoneWindowAccum(order: any, backCents: number) {
    if (!backCents) return;
    const rule = await this.prisma.grantRule.findUnique({ where: { scene: 'milestone' } });
    const win = this.ruleWindow(rule);
    if (!win) return;
    const paidAt = order.payTime ?? order.createdAt;
    if (!paidAt || !this.inWindow(win, paidAt)) return;
    const user = await this.prisma.user.findUnique({ where: { id: order.userId } });
    if (!user || !user.milestoneWindowKey || user.milestoneWindowKey !== win.key) return;
    const back = Math.min(backCents, user.milestoneWindowAccum ?? 0);
    if (back > 0) {
      await this.prisma.user.update({
        where: { id: order.userId },
        data: { milestoneWindowAccum: { decrement: back } },
      });
    }
  }

  /**
   * 退款后按累计实付重算满额档：多出来的「未用」满额券作废（只数发放账本里的满额券，不误伤抽奖/充值发的同款券），
   * 已核销的券对应档位保留（避免退款后又能重新领同一档）。常青与活动窗模式分别用各自口径。
   */
  private async reconcileMilestoneAfterRefund(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) return;
    // 档位步长与奖励券都跟发放规则走（与 tryMilestoneCoupons 同源）：规则换券/改步长后退款才不会作废错券
    const rule = await this.prisma.grantRule.findUnique({ where: { scene: 'milestone' }, include: { coupon: true } });
    const p = this.ruleParams(rule);
    const stepCents = Math.max(1, Number(p.stepCents ?? MEMBER.MILESTONE_STEP_CENTS));
    const win = this.ruleWindow(rule);

    let level: number;
    let targetLevel: number;
    let windowMode = false;
    if (win) {
      // 活动窗：窗进度与当前活动 key 不匹配（换过活动 / 从未开窗）就不动，避免误作废新活动的券
      if (!user.milestoneWindowKey || user.milestoneWindowKey !== win.key) return;
      level = user.milestoneWindowLevel ?? 0;
      targetLevel = Math.floor((user.milestoneWindowAccum ?? 0) / stepCents);
      windowMode = true;
    } else {
      level = user.couponMilestoneLevel ?? 0;
      targetLevel = Math.floor((user.paidAmountAccum ?? 0) / stepCents);
    }
    const excess = level - targetLevel;
    if (excess <= 0) return;

    // 没配券（或券模板已删）：无法作废具体券，只把档位降到目标（防将来重开/补发时重复发多出的档）
    if (!rule?.couponId) {
      const data: any = windowMode ? { milestoneWindowLevel: targetLevel } : { couponMilestoneLevel: targetLevel };
      await this.prisma.user.update({ where: { id: userId }, data });
      return;
    }

    // 作废“满额发的、仍未使用的”多余券（数发放账本，精确到满额来源）
    const logs = await this.prisma.grantLog.findMany({
      where: { source: 'milestone', userId, couponId: rule.couponId, userCouponId: { not: null } },
      orderBy: { id: 'desc' },
    });
    const ids = logs.map((l: any) => l.userCouponId);
    const ucs = ids.length
      ? await this.prisma.userCoupon.findMany({ where: { id: { in: ids } }, select: { id: true, status: true } })
      : [];
    const statusById = new Map(ucs.map((u: any) => [u.id, u.status]));
    let voided = 0;
    for (const l of logs) {
      if (voided >= excess) break;
      const st = statusById.get(l.userCouponId);
      if (st === 1) {
        await this.prisma.userCoupon.update({
          where: { id: l.userCouponId },
          data: { status: 4 },
        });
        voided += 1;
      }
    }
    // 已核销的券对应档位保留，避免退款后又能重新领同一档
    const newLevel = level - voided;
    const data2: any = windowMode ? { milestoneWindowLevel: newLevel } : { couponMilestoneLevel: newLevel };
    await this.prisma.user.update({ where: { id: userId }, data: data2 });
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
      // “一年一张”数发放账本（source=birthday），不数手里的券：同款券被充值/抽奖发过不占生日名额
      const { year } = beijingYmd();
      const issuedThisYear = await this.countBySourceSince(u.id, 'birthday', yearStart);
      if (issuedThisYear > 0) continue;

      const res = await this.prisma.$transaction((tx) =>
        this.grantReward(tx, {
          source: 'birthday', userId: u.id,
          eventKey: `birthday:${u.id}:${year}`,
          couponId: tpl.id, validFrom, validTo,
          remark: '生日礼',
        }),
      );
      if (!res.created) continue;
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

  // 参与抽奖的奖池（enabled=1 按权重；券奖品必须能发出——券模板存在且启用，否则不入池，防止中奖却发不出）
  // 另滤掉已发完的奖品（stock=0）：让奖池、权重与前端看到的库存三者同源，不会出现“抽中一个没货的奖”。
  private async loadLotteryPool(): Promise<any[]> {
    const prizes = await this.prisma.lotteryPrize.findMany({
      where: { enabled: 1 },
      include: { coupon: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    return prizes.filter(
      (p: any) =>
        (p.type === 1 || (p.couponId && p.coupon && p.coupon.isActive === 1)) &&
        (p.stock == null || p.stock > 0),
    );
  }

  // 券模板 → 抽奖展示文案（面额/门槛听券模板，与中奖发奖同源）
  private prizeCouponDesc(c: any): { amountText: string; condText: string; isFree: boolean } {
    if (!c) return { amountText: '', condText: '', isFree: false };
    const rate = c.discountRate != null ? Number(c.discountRate) : null;
    if (c.type === 4) return { amountText: '免单', condText: '整单免单', isFree: true };
    if (c.type === 5) return { amountText: rate != null ? `${(rate * 10).toFixed(1)}折` : '', condText: '全场折扣', isFree: false };
    if (c.type === 6) return { amountText: '兑换券', condText: '指定商品可用', isFree: false };
    const cents = Number(c.discountCents ?? 0);
    return {
      amountText: cents > 0 ? `${(cents / 100).toFixed(0)}元` : '',
      condText: c.type === 1 && c.thresholdCents ? `满${((c.thresholdCents ?? 0) / 100).toFixed(0)}用` : '无门槛',
      isFree: false,
    };
  }

  // 用户端看到的抽奖信息：活动开关 + 抽奖门槛 + 我的剩余机会 + 奖池(脱敏成展示用)
  async getLottery(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BizError(ErrorCode.MEMBER_NOT_FOUND);
    const cfg = await this.loadLotteryConfig();
    const prizes = await this.loadLotteryPool();
    return {
      enabled: (cfg.enabled ?? 0) === 1,
      drawCostType: cfg.drawCostType ?? 0,
      drawCostPoints: cfg.drawCostPoints ?? 100,
      chances: user.lotteryChances ?? 0,
      pool: prizes.map((p: any) => {
        const desc = p.type === 1
          ? { amountText: `${p.pointsAmount ?? 0}`, condText: '积分', isFree: false }
          : this.prizeCouponDesc(p.coupon);
        return { id: p.id, name: p.name, type: p.type, ...desc };
      }),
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
      // 认窗：规则停用或当前不在时间窗内 → 卡不展示（与发放一致）
      if (!r || !this.ruleActiveAt(r) || !ok) return null;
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
    if ((cfg.enabled ?? 0) !== 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '活动暂未开始');
    const prizes = await this.loadLotteryPool();
    // weight 语义 = “中奖百分比”（管理端限定 1-100 整数、启用合计 ≤100）：
    // 权重和 <100 的部分 = 落空（谢谢参与）带；≥100 无落空。与 doDraw 的“按占比必中”旧口径对齐收口。
    const winWeight = prizes.reduce((s: number, p: any) => s + (Number(p.weight) || 0), 0);
    if (!prizes.length || winWeight <= 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '奖池还没准备好，晚点再来试试吧');
    const drawWeight = winWeight + Math.max(0, 100 - winWeight);

    const costType = cfg.drawCostType ?? 0;
    const costPoints = cfg.drawCostPoints ?? 100;
    // 后端裸奔防御：积分抽奖消耗必须为正整数（负数会让 points.decrement(-n) 变成加积分）
    if (costType === 1 && (!Number.isInteger(costPoints) || costPoints < 1)) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '抽奖配置有误：单次消耗积分需为 ≥1 的整数');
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
        await this.guardedClaim(tx.user, { where: { id: userId, points: { gte: costPoints } }, data: { points: { decrement: costPoints } } },
          () => { throw new BizError(ErrorCode.POINTS_INSUFFICIENT); });
        await tx.pointLog.create({ data: { userId, amount: -costPoints, type: MEMBER.POINT_LOTTERY_COST, remark: '抽奖消耗' } });
      } else {
        await this.guardedClaim(tx.user, { where: { id: userId, lotteryChances: { gt: 0 } }, data: { lotteryChances: { decrement: 1 } } },
          () => { throw new BizError(ErrorCode.VALIDATION_ERROR, '抽奖机会用完啦'); });
      }
      result = picked
        ? await this.grantPrizeTx(tx, userId, picked)
        : { kind: 'miss', name: '谢谢参与' };
    });
    return result;
  }

  // 发奖（在事务内执行）：积分直接加；券发账本标记的已有券模板（面额/门槛/有效期都听券模板，不按名新建）
  private async grantPrizeTx(tx: Prisma.TransactionClient, userId: number, p: any): Promise<any> {
    // 奖品份数库存：条件扣减防并发超发（两个请求同时抽中最后一份时，只能有一个抢到）。
    // 没抢到的当次抽奖仍算“已消耗”（次数/积分已扣），退化为落空——这与现有
    // 「中奖但券模板不可用 → miss」口径一致，不退款只降级为谢谢参与。
    if (p.stock != null) {
      const took = await tx.lotteryPrize.updateMany({ where: { id: p.id, stock: { gt: 0 } }, data: { stock: { decrement: 1 } } });
      if (took.count !== 1) return { kind: 'miss', name: '谢谢参与' };
    }
    if (p.type === 1) {
      const amt = p.pointsAmount ?? 0;
      if (amt > 0) {
        await this.grantReward(tx, {
          source: 'lottery_prize', userId,
          pointsAmount: amt, pointLogType: MEMBER.POINT_LOTTERY_WIN,
          remark: `抽奖中奖：${p.name}`,
        });
      }
      return { kind: 'points', name: p.name, pointsAmount: amt };
    }
    // 券奖品：没有可选券模板（被删/未配）→ 视为落空，不发（loadLotteryPool 已过滤，此处防御）
    if (!p.couponId || !p.coupon) return { kind: 'miss', name: '谢谢参与' };
    const res = await this.grantReward(tx, {
      source: 'lottery_prize', userId,
      couponId: p.couponId,
      remark: `抽奖中奖：${p.name}`,
    });
    if (!res.created) {
      // 券模板配额/限领没过→归还刚占的奖品份数，否则奖池会被“抽中但没发出”空耗到零。
      if (p.stock != null) {
        await tx.lotteryPrize.update({ where: { id: p.id }, data: { stock: { increment: 1 } } });
      }
      return { kind: 'miss', name: '谢谢参与' };
    }
    const desc = this.prizeCouponDesc(p.coupon);
    return {
      kind: 'coupon',
      name: p.name,
      couponId: p.coupon.id,
      isFree: desc.isFree,
      amountText: desc.amountText,
      condText: desc.condText,
    };
  }

  // 注册送抽奖机会（账本幂等：eventKey 已发过则跳过）
  async grantRegisterLotteryChances(userId: number) {
    const cfg = await this.loadLotteryConfig();
    if (!cfg.enabled) return;
    const n = cfg.chancesOnRegister ?? 0;
    if (n <= 0) return;
    await this.prisma.$transaction((tx) =>
      this.grantReward(tx, {
        source: 'lottery_chances', userId,
        eventKey: `lottery_chances:register:${userId}`,
        chancesAmount: n,
        remark: '注册送抽奖次数',
      }),
    );
  }

  // 支付成功送抽奖机会（订单 lotteryGranted 抢占 + 账本 eventKey 双保险）
  async grantOrderLotteryChances(userId: number, orderId: number) {
    const cfg = await this.loadLotteryConfig();
    if (!cfg.enabled) return;
    const n = cfg.chancesPerOrder ?? 0;
    if (n <= 0) return;
    await this.prisma.$transaction((tx) =>
      this.grantReward(tx, {
        source: 'lottery_chances', userId, orderId,
        eventKey: `lottery_chances:order:${orderId}`,
        chancesAmount: n,
        remark: '下单送抽奖次数',
      }),
    );
  }

  /**
   * 试算某张券在一笔单上的优惠额。
   * @param opts.skipThreshold 只验「券本身能不能用」，不判金额门槛。
   *   混合单在**建子单之前**做券预验时用：那时整组商品额还不存在（子单应付含规格加价，
   *   拿 basePrice 估算会算错），真实门槛由调用方拿到逐子单金额后再判。
   *   此前混合单预验直接传 goodsCents=0，导致任何 thresholdCents>0 的满减券
   *   在混合单上必然被拒、还误报“金额不够”。
   */
  async quoteUserCoupon(
    userId: number,
    userCouponId: number,
    goodsCents: number,
    freightCents: number,
    opts: { skipThreshold?: boolean } = {},
  ) {
    const now = new Date();
    const uc = await this.prisma.userCoupon.findFirst({
      where: { id: userCouponId, userId, status: 1, validFrom: { lte: now }, validTo: { gte: now } },
      include: { coupon: true },
    });
    if (!uc) throw new BizError(ErrorCode.COUPON_UNAVAILABLE);
    const c = uc.coupon;
    if (!c || c.isActive !== 1) throw new BizError(ErrorCode.COUPON_UNAVAILABLE);
    // 券模板的活动截止：模板过期之后，此前发出的券也不再可用。
    // 否则后台提示「该券模板已过期」，而实际核销完全不看它，活动结束后旧券仍能长期核销。
    if (c.expiresAt && c.expiresAt < now) throw new BizError(ErrorCode.COUPON_UNAVAILABLE);
    let discount = 0;
    if (c.type === 1) {
      if (!opts.skipThreshold && (c.thresholdCents || 0) > goodsCents) {
        throw new BizError(ErrorCode.VALIDATION_ERROR, '未满该券使用门槛');
      }
      discount = c.discountCents || 0;
    } else if (c.type === 2) {
      discount = c.discountCents || 0;
    } else if (c.type === 4) {
      discount = goodsCents + freightCents;
    } else if (c.type === 5) {
      const rate = Number(c.discountRate || 1);
      discount = Math.round(goodsCents * (1 - rate));
    } else if (c.type === 6) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '兑换券暂请分开下单');
    }
    discount = Math.min(Math.max(0, discount), goodsCents + freightCents);
    return { discount, couponId: c.id, userCouponId: uc.id };
  }

  async occupyUserCoupon(userCouponId: number, userId: number, orderId: number) {
    const r = await this.prisma.userCoupon.updateMany({
      where: { id: userCouponId, userId, status: 1 },
      data: { status: 2, usedAt: new Date(), usedOrderId: orderId },
    });
    if (r.count !== 1) throw new BizError(ErrorCode.COUPON_ALREADY_USED);
  }

  async releaseUserCoupon(userCouponId: number, userId: number, orderId: number) {
    await this.prisma.userCoupon.updateMany({
      where: { id: userCouponId, userId, status: 2, usedOrderId: orderId },
      data: { status: 1, usedAt: null, usedOrderId: null },
    });
  }

  async listCoupons(userId: number) {
    const now = new Date();
    const list = await this.prisma.userCoupon.findMany({
      where: { userId },
      include: { coupon: true },
      orderBy: [{ status: 'asc' }, { validTo: 'asc' }],
    });
    return list.map((uc: any) => {
      const expired = uc.status === 1 && uc.validTo < now;
      const status = expired ? 3 : uc.status;
      return {
        id: uc.id,
        name: uc.coupon.name,
        type: uc.coupon.type,
        thresholdCents: uc.coupon.thresholdCents,
        discountCents: uc.coupon.discountCents,
        discountRate: uc.coupon.discountRate != null ? Number(uc.coupon.discountRate) : null,
        status,
        usable: status === 1,
        validFrom: uc.validFrom,
        validTo: uc.validTo,
      };
    });
  }
}
