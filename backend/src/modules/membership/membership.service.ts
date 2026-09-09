import { Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { QueueService } from '../../common/queue/queue.service';
import { RedisService } from '../../common/redis/redis.service';
import { Errors } from '../../common/utils/business';
import { getLogger } from '../../common/logger/logger';
import {
  EARN_EVENT, EARN_RULE_NAME, PaidCtx, bizIdOf, earnPoints, idempotencyKey,
  netGoodsCents, shouldResumeFulfill, quoteCalc, pointsToCents,
} from './membership.util';
import { evalConditionList, CondFacts } from './membership.conditions';

const logger = getLogger('Membership');

@Injectable()
export class MembershipService implements OnModuleInit {
  constructor(
    private prisma: PrismaService,
    private queue: QueueService,
    private redis: RedisService,
  ) {}

  async onModuleInit() {
    try {
      await this.ensureDefaults();
    } catch (e: any) {
      logger.error({ err: e?.message || e }, 'ensureDefaults');
    }
  }

  /** 出厂等级 + 消费返积分规则，幂等 */
  async ensureDefaults() {
    const levels = [
      { name: '普通会员', threshold: 0, discountRate: 100, sortOrder: 0 },
      { name: '银卡', threshold: 50000, discountRate: 95, sortOrder: 1 },
      { name: '金卡', threshold: 200000, discountRate: 90, sortOrder: 2 },
    ];
    for (const lv of levels) {
      const hit = await this.prisma.memberLevel.findFirst({ where: { name: lv.name } });
      if (!hit) await this.prisma.memberLevel.create({ data: { ...lv, isActive: 1 } });
    }
    const earn = await this.prisma.membershipRule.findFirst({ where: { name: EARN_RULE_NAME } });
    if (!earn) {
      await this.prisma.membershipRule.create({
        data: {
          name: EARN_RULE_NAME,
          event: EARN_EVENT,
          phase: 'fulfill',
          schemaVersion: 1,
          conditions: [],
          actions: [{ type: 'grantPoints', params: { source: 'net-goods' } }],
          priority: 100,
          stackable: 1,
          status: 1,
        },
      });
    }
    let firstTpl = await this.prisma.couponTemplate.findFirst({ where: { name: '新客5元券' } });
    if (!firstTpl) {
      firstTpl = await this.prisma.couponTemplate.create({
        data: {
          name: '新客5元券', type: 1, threshold: 0, value: 500,
          validType: 2, validDays: 30, perLimit: 1, stackable: 1, isActive: 1, scope: { mode: 'all' },
        },
      });
    }
    if (!(await this.prisma.membershipRule.findFirst({ where: { name: '新客首单礼' } }))) {
      await this.prisma.membershipRule.create({
        data: {
          name: '新客首单礼', event: 'order.first', phase: 'fulfill', schemaVersion: 1,
          conditions: [],
          actions: [
            { type: 'grantPoints', params: { amount: 100 } },
            { type: 'grantCoupon', params: { templateId: firstTpl.id } },
          ],
          priority: 10, stackable: 1, status: 1,
        },
      });
    }
    let bdayTpl = await this.prisma.couponTemplate.findFirst({ where: { name: '生日5元券' } });
    if (!bdayTpl) {
      bdayTpl = await this.prisma.couponTemplate.create({
        data: {
          name: '生日5元券', type: 1, threshold: 0, value: 500,
          validType: 2, validDays: 7, perLimit: 1, stackable: 1, isActive: 1, scope: { mode: 'all' },
        },
      });
    }
    if (!(await this.prisma.membershipRule.findFirst({ where: { name: '生日礼' } }))) {
      await this.prisma.membershipRule.create({
        data: {
          name: '生日礼', event: 'member.birthday', phase: 'fulfill', schemaVersion: 1,
          conditions: [],
          actions: [{ type: 'grantCoupon', params: { templateId: bdayTpl.id } }],
          priority: 20, stackable: 1, status: 1,
        },
      });
    }
  }

  /**
   * 报价期算价（preview 只读；create 由 order-create 传 tx 落占用）。
   * 散客/店主/未绑手机号 → 零优惠（接缝⑧：资格在入口拦，不进动作）。
   */
  async quote(
    userId: number,
    input: { totalAmount: number; freightAmount: number; couponId?: number | null; usePoints?: number | boolean | null },
    tx?: any,
  ) {
    const db = tx || this.prisma;
    if (!(await this.isMember(userId))) return { discountAmount: 0, breakdown: null, couponId: null, needPoints: 0 };
    const acc = await db.memberAccount.findUnique({ where: { userId } });
    if (!acc || acc.status !== 1) return { discountAmount: 0, breakdown: null, couponId: null, needPoints: 0 };
    // 等级折
    const level = await db.memberLevel.findUnique({ where: { id: acc.levelId } });
    const rate = level && level.isActive === 1 ? level.discountRate : 100;
    // 券：顾客已选的（不可用整单失败在调用方）；未选 → 不自动选（出厂：自动选最优留给后台开关，第一版仅手选）
    let coupon: { id: number; threshold: number; couponOffCents: number; stackable: number; discountRate?: number; maxDiscount?: number } | null = null;
    if (input.couponId) {
      const mc = await db.memberCoupon.findUnique({ where: { id: input.couponId }, include: { template: true } });
      if (!mc || mc.userId !== userId) throw Errors.paramInvalid('优惠券不存在');
      if (mc.status !== 1) throw Errors.paramInvalid('优惠券不可用');
      const t = mc.template;
      if (!t || t.isActive !== 1) throw Errors.paramInvalid('优惠券已下架');
      const now = new Date();
      if (mc.expireAt && mc.expireAt.getTime() < now.getTime()) throw Errors.paramInvalid('优惠券已过期');
      if (t.validEnd && t.validEnd.getTime() < now.getTime()) throw Errors.paramInvalid('优惠券已过期');
      coupon = {
        id: mc.id,
        threshold: t.threshold,
        couponOffCents: t.type === 2 ? 0 : this.couponValueCents(t),
        discountRate: t.type === 2 ? t.value : undefined,
        maxDiscount: t.maxDiscount ?? undefined,
        stackable: t.stackable,
      };
    }
    const usePts = input.usePoints !== 0 && input.usePoints !== false;
    const r = quoteCalc({
      totalAmount: input.totalAmount,
      freightAmount: input.freightAmount,
      levelDiscountRate: rate,
      coupon,
      memberPoints: usePts ? acc.points : 0,
      memberOccupied: acc.pointsOccupied,
    });
    return {
      discountAmount: r.discountAmount,
      breakdown: { levelOff: r.levelOff, couponOff: r.couponOff, pointsOff: r.pointsOff },
      couponId: coupon?.id ?? null,
      needPoints: r.needPoints,
    };
  }

  /** 券面值→分：满减/现金=面值；折扣=按商品额打 N 折的减免（调用方折后基数，此处只出上限分） */
  private couponValueCents(t: any): number {
    if (t.type === 1 || t.type === 4) return Math.max(0, t.value || 0); // 满减 / 无门槛现金
    if (t.type === 2) {
      const rate = Math.min(100, Math.max(1, t.value || 100));
      // 折扣券减免 = 面值字段存折扣率；实际减免由 quoteCalc 按折后额上限截断，这里给理论上限（门槛额×(100-rate)/100）
      return Math.floor((Math.max(t.threshold, 0) * (100 - rate)) / 100);
    }
    return 0; // 兑换券(type=3)报价期不减钱，走商品履约（第一版不开放兑商品）
  }

  /**
   * 下单事务内：占用积分 + 占用券 + 写订单优惠列（create 传 tx；失败抛错回滚整单）。
   * 报价结果由调用方传入（create 内已重算），此处只做条件更新占用。
   */
  async occupyInTx(
    tx: any,
    userId: number,
    orderRef: { orderId?: number; groupId?: number },
    q: { discountAmount: number; breakdown: { levelOff: number; couponOff: number; pointsOff: number } | null; couponId: number | null; needPoints: number },
  ) {
    if (!q.breakdown || (q.discountAmount <= 0)) return;
    // 积分占用：条件更新防并发打穿（points >= need）；封顶吐回在 releasePointsOccupied
    if (q.needPoints > 0) {
      const acc = await tx.memberAccount.findUnique({ where: { userId } });
      if (!acc) throw Errors.paramInvalid('积分账户不存在');
      const ok = await tx.memberAccount.updateMany({
        where: { userId, points: { gte: q.needPoints }, status: 1 },
        data: { points: { decrement: q.needPoints }, pointsOccupied: { increment: q.needPoints } },
      });
      if (ok.count !== 1) throw Errors.paramInvalid('积分余额不足，请调整抵现金额');
      await tx.pointTransaction.create({
        data: {
          memberId: acc.id,
          userId,
          changeAmount: -q.needPoints,
          afterAmount: acc.points - q.needPoints,
          reason: 'occupy',
          orderId: orderRef.orderId || null,
          groupId: orderRef.groupId || null,
        },
      });
    }
    // 券占用：仅未用状态可占，原子抢占防并发双用
    if (q.couponId) {
      const ok = await tx.memberCoupon.updateMany({
        where: { id: q.couponId, userId, status: 1 },
        data: { status: 2, occupiedOrderId: orderRef.orderId || null },
      });
      if (ok.count !== 1) throw Errors.paramInvalid('优惠券已被使用，请刷新');
    }
  }

  /** 未付取消/超时/关单：释放积分占用与券（同一处入口，对齐 releaseUnpaidSideEffects） */
  async releaseUnpaid(orderRef: { orderId?: number; groupId?: number }) {
    try {
      const wherePts = orderRef.groupId ? { groupId: orderRef.groupId, reason: 'occupy' } : { orderId: orderRef.orderId || 0, reason: 'occupy' };
      const occupied = await this.prisma.pointTransaction.findFirst({ where: wherePts, orderBy: { id: 'desc' } });
      if (occupied && occupied.changeAmount < 0) {
        const need = -occupied.changeAmount;
        const acc = await this.prisma.memberAccount.findUnique({ where: { userId: occupied.userId } });
        if (acc) {
          await this.prisma.$transaction(async (tx) => {
            await tx.memberAccount.update({
              where: { id: acc.id },
              data: {
                points: { increment: need },
                pointsOccupied: { decrement: need },
              },
            });
            await tx.pointTransaction.update({
              where: { id: occupied.id },
              data: { note: 'released' },
            });
          });
        }
      }
      // 释放占用中的券（订单/组维度）
      if (orderRef.orderId) {
        await this.prisma.memberCoupon.updateMany({
          where: { status: 2, occupiedOrderId: orderRef.orderId },
          data: { status: 1, occupiedOrderId: null },
        });
      }
    } catch (e: any) {
      logger.error({ orderRef, err: e?.message || e }, 'releaseUnpaid');
      throw e;
    }
  }

  async getMe(userId: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, phoneEncrypted: true },
    });
    if (!user) return null;
    const acc = await this.prisma.memberAccount.findUnique({
      where: { userId },
      include: { level: true },
    });
    const levels = await this.prisma.memberLevel.findMany({
      where: { isActive: 1 },
      orderBy: { threshold: 'asc' },
    });
    const growth = acc?.growthValue || 0;
    const next = levels.find((l) => l.threshold > growth);
    return {
      member: !!(user.phoneEncrypted && user.role !== 2),
      points: acc?.points || 0,
      pointsOccupied: acc?.pointsOccupied || 0,
      growthValue: growth,
      totalSpent: acc?.totalSpent || 0,
      birthday: acc?.birthday ? acc.birthday.toISOString().slice(0, 10) : null,
      level: acc?.level ? { id: acc.level.id, name: acc.level.name, discountRate: acc.level.discountRate } : null,
      nextLevel: next ? { name: next.name, need: next.threshold - growth } : null,
    };
  }

  /**
   * 付款成功唯一入口。先同步累加消费/成长（下一单能看见），再入队发分。
   * 全程幂等；散客/店主/未绑手机号直接返回。
   */
  async emitPaid(input: { orderId?: number; groupId?: number }) {
    try {
      const ctx = await this.buildCtx(input);
      if (!ctx) return;
      if (!(await this.isMember(ctx.userId))) return;
      await this.creditAccountSync(ctx);
      await this.settleOccupation(ctx); // 占用转消耗（幂等）
      await this.queue.enqueueMembershipPaid({
        orderId: ctx.orderId || null,
        groupId: ctx.groupId || null,
      });
    } catch (e: any) {
      logger.error({ input, err: e?.message || e }, 'emitPaid');
    }
  }

  /** 付款成功：占用积分转消耗（pointsOccupied 扣减）；占用券置已用。幂等：按订单/组查占用流水。 */
  private async settleOccupation(ctx: PaidCtx) {
    const whereOcc = ctx.groupId
      ? { groupId: ctx.groupId, reason: 'occupy' }
      : { orderId: ctx.orderId || 0, reason: 'occupy' };
    const occ = await this.prisma.pointTransaction.findFirst({ where: whereOcc, orderBy: { id: 'desc' } });
    if (occ && occ.changeAmount < 0 && occ.note !== 'settled' && occ.note !== 'released') {
      const used = -occ.changeAmount;
      await this.prisma.$transaction(async (tx) => {
        await tx.memberAccount.updateMany({
          where: { userId: ctx.userId, pointsOccupied: { gte: used } },
          data: { pointsOccupied: { decrement: used } },
        });
        await tx.pointTransaction.update({ where: { id: occ.id }, data: { note: 'settled' } });
      });
      // 券置已用（单单挂 orderId）
      if (ctx.orderId) {
        await this.prisma.memberCoupon.updateMany({
          where: { status: 2, occupiedOrderId: ctx.orderId },
          data: { status: 3, usedAt: new Date(), usedOrderId: ctx.orderId },
        });
      }
    }
  }

  /** 队列 worker / 定时补跑：从库重载金额，不信队列 payload */
  async fulfillFromJob(input: { orderId?: number | null; groupId?: number | null }) {
    const ctx = await this.buildCtx({
      orderId: input.orderId || undefined,
      groupId: input.groupId || undefined,
    });
    if (!ctx) return;
    if (!(await this.isMember(ctx.userId))) return;
    await this.creditAccountSync(ctx);
    const times = await this.earnMultiplier(ctx);
    await this.fulfillEarn(ctx, times);
    await this.runFulfillEvent('order.paid', ctx, { skipNames: [EARN_RULE_NAME] });
    await this.maybeFirst(ctx);
  }

  async fulfillEarn(ctx: PaidCtx, times = 1) {
    if (!(await this.isMember(ctx.userId))) return;
    const rule = await this.prisma.membershipRule.findFirst({
      where: { name: EARN_RULE_NAME, status: 1 },
    });
    if (!rule) return;
    const bizId = bizIdOf(ctx);
    const key = idempotencyKey(EARN_EVENT, bizId, rule.id, ctx.userId);
    const claimed = await this.claimLog(rule.id, ctx, key, EARN_EVENT);
    if (claimed === 'done' || claimed === 'skip') return;

    const net = netGoodsCents(ctx.goodsAmount, ctx.discountAmount);
    const act = (Array.isArray(rule.actions) ? rule.actions as any[] : []).find((a) => a?.type === 'grantPoints');
    const cpp = Math.max(1, Number(act?.params?.centsPerPoint) || 100);
    const pts = Math.floor(net / cpp) * Math.max(1, times);
    if (pts > 0) await this.grantPointsOnce(ctx, rule.id, pts);

    await this.prisma.ruleExecutionLog.updateMany({
      where: { idempotencyKey: key, result: 3 },
      data: { result: 1, actionsSnapshot: { grantPoints: pts } },
    });
  }

  async retryPendingFulfill() {
    const pending = await this.prisma.ruleExecutionLog.findMany({
      where: { result: 3, event: EARN_EVENT },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
    for (const row of pending) {
      try {
        await this.fulfillFromJob({ orderId: row.orderId, groupId: row.groupId });
      } catch (e: any) {
        logger.error({ id: row.id, err: e?.message || e }, 'retryPendingFulfill');
      }
    }
    // 已付但从未 emit（回调在入队前崩溃）：补跑账户累加 + 发分
    const stale = await this.prisma.order.findMany({
      where: { status: { in: [2, 8] }, groupId: null, growthAwarded: 0, paidAmount: { gt: 0 } },
      take: 30,
      orderBy: { payTime: 'asc' },
    });
    for (const o of stale) {
      await this.emitPaid({ orderId: o.id });
    }
    const staleG = await this.prisma.orderGroup.findMany({
      where: { status: 2, growthAwarded: 0, paidAmount: { gt: 0 } },
      take: 20,
      orderBy: { payTime: 'asc' },
    });
    for (const g of staleG) {
      await this.emitPaid({ groupId: g.id });
    }
  }

  /** 合并事务内调用：账户行合并（不能改挂 user_id 撞唯一），流水改挂 */
  async mergeAccountsInTx(tx: Prisma.TransactionClient, keepId: number, fromId: number) {
    const fromAcc = await tx.memberAccount.findUnique({ where: { userId: fromId } });
    if (!fromAcc) {
      await tx.pointTransaction.updateMany({ where: { userId: fromId }, data: { userId: keepId } });
      await tx.growthTransaction.updateMany({ where: { userId: fromId }, data: { userId: keepId } });
      await tx.ruleExecutionLog.updateMany({ where: { userId: fromId }, data: { userId: keepId } });
      return;
    }
    let keepAcc = await tx.memberAccount.findUnique({ where: { userId: keepId } });
    if (!keepAcc) {
      await tx.memberAccount.update({ where: { id: fromAcc.id }, data: { userId: keepId } });
      keepAcc = await tx.memberAccount.findUnique({ where: { userId: keepId } });
    } else {
      const points = keepAcc.points + fromAcc.points;
      const occupied = keepAcc.pointsOccupied + fromAcc.pointsOccupied;
      const growth = keepAcc.growthValue + fromAcc.growthValue;
      const spent = keepAcc.totalSpent + fromAcc.totalSpent;
      const levels = await tx.memberLevel.findMany({ where: { isActive: 1 }, orderBy: { threshold: 'desc' } });
      const lv = levels.find((l) => growth >= l.threshold) || levels[levels.length - 1];
      await tx.memberAccount.update({
        where: { id: keepAcc.id },
        data: {
          points,
          pointsOccupied: occupied,
          growthValue: growth,
          totalSpent: spent,
          levelId: lv?.id || keepAcc.levelId,
          birthday: keepAcc.birthday || fromAcc.birthday,
        },
      });
      await tx.memberAccount.delete({ where: { id: fromAcc.id } });
    }
    const keepMemberId = keepAcc!.id;
    await tx.pointTransaction.updateMany({ where: { userId: fromId }, data: { userId: keepId, memberId: keepMemberId } });
    await tx.growthTransaction.updateMany({ where: { userId: fromId }, data: { userId: keepId, memberId: keepMemberId } });
    await tx.ruleExecutionLog.updateMany({ where: { userId: fromId }, data: { userId: keepId } });
  }

  /**
   * 退款回收（接缝③）：人工退款登记成功后调用。
   * ① 扣回本单发放的积分/成长值 + 同步扣 total_spent；② 返还本单抵现占用/消耗的积分；③ 作废本单发出且未用的券（第一版本单发放券链路未开，预留）。
   * 每步幂等：查重流水，已回收则跳过。
   */
  async revokeOnRefund(orderRef: { orderId?: number; groupId?: number }) {
    try {
      const whereOrder = orderRef.groupId ? { groupId: orderRef.groupId } : { orderId: orderRef.orderId || 0 };
      const earn = await this.prisma.pointTransaction.findFirst({
        where: { ...whereOrder, reason: 'earn-order', changeAmount: { gt: 0 } },
        orderBy: { id: 'desc' },
      });
      const growth = await this.prisma.growthTransaction.findFirst({
        where: { ...whereOrder, reason: 'consume' },
        orderBy: { id: 'desc' },
      });
      const redeem = await this.prisma.pointTransaction.findFirst({
        where: { ...whereOrder, reason: 'occupy' },
        orderBy: { id: 'desc' },
      });
      if (!earn && !growth && !redeem) return; // 非会员单/未发过：空跑
      const userId = earn?.userId || growth?.userId || redeem?.userId;
      if (!userId) return;
      const acc = await this.prisma.memberAccount.findUnique({ where: { userId } });
      if (!acc) return;
      await this.prisma.$transaction(async (tx) => {
        let pts = acc.points;
        let occ = acc.pointsOccupied;
        let growthVal = acc.growthValue;
        let spent = acc.totalSpent;
        // ① 扣回发放积分
        if (earn && earn.changeAmount > 0 && earn.note !== 'refunded') {
          pts -= earn.changeAmount;
          await tx.pointTransaction.create({
            data: {
              memberId: acc.id, userId,
              changeAmount: -earn.changeAmount,
              afterAmount: Math.max(0, pts),
              reason: 'refund-revoke',
              orderId: earn.orderId, groupId: earn.groupId,
              note: `revoke:${earn.id}`,
            },
          });
          await tx.pointTransaction.update({ where: { id: earn.id }, data: { note: 'refunded' } });
        }
        // ② 返还本单抵现（占用态或已消耗态都回可用）
        if (redeem && redeem.changeAmount < 0 && redeem.note !== 'refunded') {
          const back = -redeem.changeAmount;
          // 付款成功后占用已转消耗（occupy 流水不改，消耗在扣减 points 体现）
          pts += back;
          occ = Math.max(0, occ - back);
          await tx.pointTransaction.create({
            data: {
              memberId: acc.id, userId,
              changeAmount: back,
              afterAmount: Math.max(0, pts),
              reason: 'refund-restore-redeem',
              orderId: redeem.orderId, groupId: redeem.groupId,
              note: `restore:${redeem.id}`,
            },
          });
          await tx.pointTransaction.update({ where: { id: redeem.id }, data: { note: 'refunded' } });
        }
        // ③ 扣成长值 + total_spent（同口径）
        if (growth && growth.changeAmount > 0 && growth.note !== 'refunded') {
          growthVal -= growth.changeAmount;
          spent -= growth.changeAmount;
          await tx.growthTransaction.create({
            data: {
              memberId: acc.id, userId,
              changeAmount: -growth.changeAmount,
              afterAmount: Math.max(0, growthVal),
              reason: 'refund-revoke',
              orderId: growth.orderId, groupId: growth.groupId,
              note: `revoke:${growth.id}`,
            },
          });
          await tx.growthTransaction.update({ where: { id: growth.id }, data: { note: 'refunded' } });
        }
        await tx.memberAccount.update({
          where: { id: acc.id },
          data: {
            points: Math.max(0, pts),
            pointsOccupied: occ,
            growthValue: Math.max(0, growthVal),
            totalSpent: Math.max(0, spent),
          },
        });
      });
    } catch (e: any) {
      logger.error({ orderRef, err: e?.message || e }, 'revokeOnRefund');
      throw e;
    }
  }

  private async isMember(userId: number): Promise<boolean> {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, phoneEncrypted: true, deletedAt: true },
    });
    if (!u || u.deletedAt) return false;
    if (u.role === 2) return false;
    return !!u.phoneEncrypted;
  }

  private async buildCtx(input: { orderId?: number; groupId?: number }): Promise<PaidCtx | null> {
    if (input.groupId) {
      const g = await this.prisma.orderGroup.findUnique({ where: { id: input.groupId } });
      if (!g || g.status !== 2) return null;
      return {
        userId: g.userId,
        groupId: g.id,
        goodsAmount: g.goodsAmount,
        discountAmount: g.discountAmount,
        freightAmount: g.freightAmount,
        paidAmount: g.paidAmount || g.finalAmount,
        serveType: g.serveType,
        deliveryType: g.deliveryType,
        payMethod: g.payMethod,
      };
    }
    if (input.orderId) {
      const o = await this.prisma.order.findUnique({ where: { id: input.orderId } });
      if (!o || ![2, 8].includes(o.status)) return null;
      if (o.groupId) return this.buildCtx({ groupId: o.groupId });
      return {
        userId: o.userId,
        orderId: o.id,
        goodsAmount: o.totalAmount,
        discountAmount: o.discountAmount,
        freightAmount: o.freightAmount,
        paidAmount: o.paidAmount || o.finalAmount,
        serveType: o.serveType,
        deliveryType: o.deliveryType,
        payMethod: o.payMethod,
      };
    }
    return null;
  }

  private async creditAccountSync(ctx: PaidCtx) {
    const net = netGoodsCents(ctx.goodsAmount, ctx.discountAmount);
    const whereDup = ctx.groupId
      ? { groupId: ctx.groupId, reason: 'consume' }
      : { orderId: ctx.orderId || 0, reason: 'consume' };
    const dup = await this.prisma.growthTransaction.findFirst({ where: whereDup });
    if (dup) return;

    const normal = await this.prisma.memberLevel.findFirst({
      where: { isActive: 1 },
      orderBy: { threshold: 'asc' },
    });
    if (!normal) return;

    await this.prisma.$transaction(async (tx) => {
      let acc = await tx.memberAccount.findUnique({ where: { userId: ctx.userId } });
      if (!acc) {
        acc = await tx.memberAccount.create({
          data: { userId: ctx.userId, levelId: normal.id, status: 1 },
        });
      }
      if (net <= 0) return;
      const growth = acc.growthValue + net;
      const spent = acc.totalSpent + net;
      const levels = await tx.memberLevel.findMany({ where: { isActive: 1 }, orderBy: { threshold: 'desc' } });
      const lv = levels.find((l) => growth >= l.threshold) || normal;
      await tx.memberAccount.update({
        where: { id: acc.id },
        data: { growthValue: growth, totalSpent: spent, levelId: lv.id },
      });
      await tx.growthTransaction.create({
        data: {
          memberId: acc.id,
          userId: ctx.userId,
          changeAmount: net,
          afterAmount: growth,
          reason: 'consume',
          orderId: ctx.orderId || null,
          groupId: ctx.groupId || null,
        },
      });
      if (ctx.groupId) {
        await tx.orderGroup.updateMany({ where: { id: ctx.groupId }, data: { growthAwarded: net } });
      } else if (ctx.orderId) {
        await tx.order.updateMany({ where: { id: ctx.orderId }, data: { growthAwarded: net } });
      }
    });
  }

  private async earnMultiplier(ctx: PaidCtx): Promise<number> {
    const rules = await this.prisma.membershipRule.findMany({ where: { event: EARN_EVENT, status: 1, phase: 'fulfill' } });
    let times = 1;
    for (const r of rules) {
      const actions = Array.isArray(r.actions) ? r.actions as any[] : [];
      const m = actions.find((a) => a?.type === 'setEarnMultiplier');
      if (!m) continue;
      if (!(await this.ruleMatches(r, ctx))) continue;
      times = Math.max(times, Number(m.params?.times) || 1);
    }
    return times;
  }

  private async ruleMatches(rule: { conditions: any }, ctx: PaidCtx): Promise<boolean> {
    const facts = await this.loadFacts(ctx);
    return evalConditionList(rule.conditions, facts);
  }

  private async loadFacts(ctx: PaidCtx): Promise<CondFacts> {
    const now = new Date();
    const acc = await this.prisma.memberAccount.findUnique({ where: { userId: ctx.userId } });
    const last = await this.prisma.order.findFirst({
      where: { userId: ctx.userId, status: { in: [2, 8] }, deletedAt: null },
      orderBy: { payTime: 'desc' },
      select: { payTime: true },
    });
    const lastPaidDays = last?.payTime ? Math.floor((now.getTime() - last.payTime.getTime()) / 86400000) : null;
    const tags = await this.prisma.memberTagRelation.findMany({ where: { userId: ctx.userId }, select: { tagId: true } });
    const paidCnt = await this.prisma.order.count({ where: { userId: ctx.userId, status: { in: [2, 8] }, deletedAt: null } });
    return {
      netGoods: netGoodsCents(ctx.goodsAmount, ctx.discountAmount),
      serveType: ctx.serveType || 0,
      deliveryType: ctx.deliveryType || 0,
      weekday: now.getDay(),
      hour: now.getHours(),
      dateStr: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
      levelId: acc?.levelId || 0,
      growth: acc?.growthValue || 0,
      spent: acc?.totalSpent || 0,
      lastPaidDays,
      tagIds: tags.map((t: any) => t.tagId),
      isFirst: paidCnt <= 1,
    };
  }

  /** 安全阀。dry=true 只判断不写 Redis。返回跳过原因或 null=通过 */
  async safetySkip(rule: any, userId: number, dry = false): Promise<string | null> {
    const now = new Date();
    if (rule.startAt && now < new Date(rule.startAt)) return 'schedule';
    if (rule.endAt && now > new Date(rule.endAt)) return 'schedule';
    if (rule.perUserLimit != null) {
      const n = await this.prisma.ruleExecutionLog.count({ where: { ruleId: rule.id, userId, result: 1 } });
      if (n >= rule.perUserLimit) return 'limit';
    }
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (rule.dailyLimit != null) {
      const k = `mbr:r:${rule.id}:u:${userId}:${dateStr}`;
      const c = Number((await this.redis.get(k)) || 0);
      if (c >= rule.dailyLimit) return 'limit';
    }
    if (rule.totalBudget != null && Number(rule.usedCount || 0) >= rule.totalBudget) return 'budget';
    const g = Number((await this.redis.get(`mbr:cb:${dateStr}`)) || 0);
    if (g >= 10000) return 'circuit-breaker';
    return null;
  }

  private async maybeFirst(ctx: PaidCtx) {
    const total = await this.prisma.order.count({
      where: { userId: ctx.userId, status: { in: [2, 8] }, deletedAt: null },
    });
    if (ctx.groupId) {
      const subs = await this.prisma.order.count({ where: { groupId: ctx.groupId, status: { in: [2, 8] }, deletedAt: null } });
      if (total > subs) return;
    } else if (total > 1) return;
    await this.runFulfillEvent('order.first', ctx);
  }

  async runFulfillEvent(event: string, ctx: PaidCtx, opts?: { skipNames?: string[] }) {
    const rules = await this.prisma.membershipRule.findMany({
      where: { event, status: 1, phase: 'fulfill' },
      orderBy: { priority: 'asc' },
    });
    const skip = new Set(opts?.skipNames || []);
    const dateStr = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}`;
    let ranExclusive = false;
    for (const rule of rules) {
      if (skip.has(rule.name)) continue;
      if (ranExclusive && rule.stackable !== 1) continue;
      if (!(await this.ruleMatches(rule, ctx))) continue;
      const why = await this.safetySkip(rule, ctx.userId, false);
      if (why) continue;
      const bizId = event === 'order.first' ? 'first' : event === 'member.birthday' ? dateStr : bizIdOf(ctx);
      const key = idempotencyKey(event, bizId, rule.id, ctx.userId);
      const claimed = await this.claimLog(rule.id, ctx, key, event, bizId);
      if (claimed === 'done' || claimed === 'skip') continue;
      const actions = Array.isArray(rule.actions) ? (rule.actions as any[]) : [];
      try {
        let ptsGranted = 0;
        for (const a of actions) {
          if (a.type === 'grantPoints' && a.params?.amount) {
            ptsGranted += Number(a.params.amount);
            await this.grantPointsOnce(ctx, rule.id, Number(a.params.amount));
          }
          if (a.type === 'grantCoupon' && a.params?.templateId) {
            await this.prisma.$transaction((tx: any) => this.grantCouponInTx(tx, ctx.userId, Number(a.params.templateId), 'rule', { ruleId: rule.id }));
          }
        }
        await this.prisma.ruleExecutionLog.updateMany({ where: { idempotencyKey: key, result: 3 }, data: { result: 1, actionsSnapshot: actions } });
        await this.prisma.membershipRule.update({ where: { id: rule.id }, data: { usedCount: { increment: 1 } } });
        if (ptsGranted > 0) {
          const ck = `mbr:cb:${dateStr}`;
          const n = await this.redis.incr(ck);
          if (n === 1) await this.redis.raw.expire(ck, 48 * 3600);
        }
        if (rule.dailyLimit != null) {
          const dk = `mbr:r:${rule.id}:u:${ctx.userId}:${dateStr}`;
          const n = await this.redis.incr(dk);
          if (n === 1) await this.redis.raw.expire(dk, 48 * 3600);
        }
        if (rule.stackable !== 1) ranExclusive = true;
      } catch (e: any) {
        logger.error({ rule: rule.name, err: e?.message || e }, 'runFulfillEvent');
      }
    }
  }

  /** 试算：用生产求值器回放最近已付单，不写库、不占 Redis */
  async simulateRule(ruleId: number) {
    const rule = await this.prisma.membershipRule.findUnique({ where: { id: ruleId } });
    if (!rule) throw Errors.paramInvalid('活动不存在');
    const orders = await this.prisma.order.findMany({
      where: { status: { in: [2, 8] }, deletedAt: null, groupId: null },
      orderBy: { payTime: 'desc' },
      take: 100,
    });
    let hit = 0;
    let estPoints = 0;
    const actions = Array.isArray(rule.actions) ? (rule.actions as any[]) : [];
    const ptsAct = actions.filter((a) => a.type === 'grantPoints').reduce((s, a) => s + (Number(a.params?.amount) || 0), 0);
    for (const o of orders) {
      const ctx: PaidCtx = {
        userId: o.userId, orderId: o.id,
        goodsAmount: o.totalAmount, discountAmount: o.discountAmount,
        freightAmount: o.freightAmount, paidAmount: o.paidAmount || o.finalAmount,
        serveType: o.serveType, deliveryType: o.deliveryType,
      };
      if (!(await this.isMember(ctx.userId))) continue;
      if (!(await this.ruleMatches(rule, ctx))) continue;
      if (await this.safetySkip(rule, ctx.userId, true)) continue;
      hit += 1;
      estPoints += ptsAct || (rule.name === EARN_RULE_NAME ? earnPoints(netGoodsCents(ctx.goodsAmount, ctx.discountAmount)) : 0);
    }
    return { scanned: orders.length, hit, estPoints, note: '只读回放最近 100 笔已付单，未改任何数据' };
  }

  /** 生日当天：给当天过生日的会员跑 birthday 规则（一天一次，幂等键带日期） */
  async runBirthdayJob() {
    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const list = await this.prisma.memberAccount.findMany({ where: { birthday: { not: null }, status: 1 }, take: 500 });
    for (const acc of list) {
      const b = acc.birthday as Date;
      const bmm = String(b.getUTCMonth() + 1).padStart(2, '0');
      const bdd = String(b.getUTCDate()).padStart(2, '0');
      if (bmm !== mm || bdd !== dd) continue;
      if (!(await this.isMember(acc.userId))) continue;
      await this.runFulfillEvent('member.birthday', {
        userId: acc.userId, goodsAmount: 0, discountAmount: 0, freightAmount: 0, paidAmount: 0,
      });
    }
  }

  private async claimLog(ruleId: number, ctx: PaidCtx, key: string, event = EARN_EVENT, bizId?: string): Promise<'ok' | 'resume' | 'skip' | 'done'> {
    try {
      await this.prisma.ruleExecutionLog.create({
        data: {
          ruleId,
          userId: ctx.userId,
          event,
          bizId: bizId || bizIdOf(ctx),
          orderId: ctx.orderId || null,
          groupId: ctx.groupId || null,
          idempotencyKey: key,
          actionsSnapshot: {},
          result: 3,
        },
      });
      return 'ok';
    } catch (e: any) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') throw e;
      const existing = await this.prisma.ruleExecutionLog.findUnique({ where: { idempotencyKey: key } });
      if (!existing) return 'skip';
      const act = shouldResumeFulfill(existing, ctx);
      if (act === 'resume') return 'resume';
      return act === 'done' ? 'done' : 'skip';
    }
  }

  private async grantPointsOnce(ctx: PaidCtx, ruleId: number, pts: number) {
    const dupWhere = ctx.groupId
      ? { groupId: ctx.groupId, reason: 'earn-order', ruleId }
      : { orderId: ctx.orderId || 0, reason: 'earn-order', ruleId };
    const dup = await this.prisma.pointTransaction.findFirst({ where: dupWhere });
    if (dup) return;

    const normal = await this.prisma.memberLevel.findFirst({ where: { isActive: 1 }, orderBy: { threshold: 'asc' } });
    if (!normal) return;

    await this.prisma.$transaction(async (tx) => {
      let acc = await tx.memberAccount.findUnique({ where: { userId: ctx.userId } });
      if (!acc) {
        acc = await tx.memberAccount.create({
          data: { userId: ctx.userId, levelId: normal.id, status: 1 },
        });
      }
      const after = acc.points + pts;
      await tx.memberAccount.update({ where: { id: acc.id }, data: { points: after } });
      await tx.pointTransaction.create({
        data: {
          memberId: acc.id,
          userId: ctx.userId,
          changeAmount: pts,
          afterAmount: after,
          reason: 'earn-order',
          orderId: ctx.orderId || null,
          groupId: ctx.groupId || null,
          ruleId,
        },
      });
      if (ctx.groupId) {
        await tx.orderGroup.updateMany({ where: { id: ctx.groupId }, data: { pointsAwarded: pts } });
      } else if (ctx.orderId) {
        await tx.order.updateMany({ where: { id: ctx.orderId }, data: { pointsAwarded: pts } });
      }
    });
  }

  // ── 顾客端：积分明细 / 券（列表·领取·积分兑换） / 等级 ──────────────

  async listPointLogs(userId: number, page: number, pageSize: number, reason?: string) {
    const where: any = { userId };
    if (reason) where.reason = reason;
    const [list, total] = await this.prisma.$transaction([
      this.prisma.pointTransaction.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.pointTransaction.count({ where }),
    ]);
    return { list, total, page, pageSize };
  }

  async listMyCoupons(userId: number) {
    const now = new Date();
    const list = await this.prisma.memberCoupon.findMany({
      where: { userId, status: { in: [1, 2, 3] }, expireAt: { gt: now } },
      include: { template: { select: { name: true, type: true, threshold: true, value: true, maxDiscount: true, scope: true, stackable: true } } },
      orderBy: { expireAt: 'asc' },
    });
    return list.map((c: any) => ({
      id: c.id,
      status: c.status, // 1未用 2占用中 3已用
      expireAt: c.expireAt,
      obtainedAt: c.obtainedAt,
      template: c.template,
    }));
  }

  /** 券模板是否在有效期（可领/可展示） */
  private templateInValidWindow(t: any, now = new Date()): boolean {
    if (t.validType === 1) {
      if (t.validStart && t.validStart > now) return false;
      if (t.validEnd && t.validEnd < now) return false;
    }
    return true;
  }

  private couponExpireAt(t: any, now = new Date()): Date {
    if (t.validType === 2 && t.validDays) {
      return new Date(now.getTime() + t.validDays * 86400000);
    }
    return t.validEnd || new Date(now.getTime() + 30 * 86400000);
  }

  async listAvailableTemplates(userId: number) {
    const now = new Date();
    const templates = await this.prisma.couponTemplate.findMany({
      where: { isActive: 1 },
      orderBy: { id: 'desc' },
    });
    const mine = await this.prisma.memberCoupon.groupBy({
      by: ['templateId'],
      where: { userId, status: { in: [1, 2] } },
      _count: { id: true },
    });
    const mineMap = new Map(mine.map((m: any) => [m.templateId, m._count.id]));
    return templates
      .filter((t: any) => this.templateInValidWindow(t, now))
      .map((t: any) => ({
        id: t.id,
        name: t.name,
        type: t.type,
        threshold: t.threshold,
        value: t.value,
        maxDiscount: t.maxDiscount,
        validDays: t.validDays,
        validEnd: t.validEnd,
        remaining: t.totalLimit == null ? null : Math.max(0, t.totalLimit - t.issuedCount),
        perLimit: t.perLimit,
        mineCount: mineMap.get(t.id) || 0,
        pointsCost: (t.scope as any)?.pointsCost ?? 0, // 积分兑换价（后台配置在 scope.pointsCost）
      }));
  }

  /** 发券核心：条件更新防超发（totalLimit）；perLimit 每人限领；领取后 N 天有效期 */
  private async grantCouponInTx(tx: any, userId: number, templateId: number, source: string, opts?: { ruleId?: number; operatorId?: number }) {
    const t = await tx.couponTemplate.findUnique({ where: { id: templateId } });
    if (!t || t.isActive !== 1) throw Errors.paramInvalid('券不存在或已下架');
    const now = new Date();
    if (!this.templateInValidWindow(t, now)) throw Errors.paramInvalid('券不在领取有效期');
    if (t.totalLimit != null) {
      const ok = await tx.couponTemplate.updateMany({
        where: { id: t.id, issuedCount: { lt: t.totalLimit } },
        data: { issuedCount: { increment: 1 } },
      });
      if (ok.count !== 1) throw Errors.paramInvalid('券已抢完');
    }
    if (t.perLimit != null) {
      const cnt = await tx.memberCoupon.count({ where: { userId, templateId, status: { in: [1, 2, 3] } } });
      if (cnt >= t.perLimit) throw Errors.paramInvalid('已达每人限领数量');
    }
    return tx.memberCoupon.create({
      data: {
        userId,
        templateId,
        status: 1,
        source,
        ruleId: opts?.ruleId ?? null,
        operatorId: opts?.operatorId ?? null,
        expireAt: this.couponExpireAt(t, now),
      },
    });
  }

  /** 顾客领券（免费领取） */
  async claimCoupon(userId: number, templateId: number) {
    if (!(await this.isMember(userId))) throw Errors.noPermission();
    const c = await this.prisma.$transaction((tx: any) => this.grantCouponInTx(tx, userId, templateId, 'manual'));
    return { ok: true, couponId: c.id };
  }

  /** 积分兑换券：模板 scope.pointsCost > 0 时按积分价扣分（条件更新防并发打穿），当场扣可用分 */
  async exchangeCoupon(userId: number, templateId: number) {
    if (!(await this.isMember(userId))) throw Errors.noPermission();
    const t = await this.prisma.couponTemplate.findUnique({ where: { id: templateId } });
    if (!t || t.isActive !== 1) throw Errors.paramInvalid('券不存在或已下架');
    const cost = Number((t.scope as any)?.pointsCost ?? 0);
    if (cost <= 0) throw Errors.paramInvalid('该券不支持积分兑换，可直接领取');
    const acc = await this.prisma.memberAccount.findUnique({ where: { userId } });
    if (!acc || acc.points < cost) throw Errors.paramInvalid('积分不足');
    const coupon = await this.prisma.$transaction(async (tx: any) => {
      // 条件更新扣分（防并发双兑）
      const ok = await tx.memberAccount.updateMany({
        where: { userId, points: { gte: cost }, status: 1 },
        data: { points: { decrement: cost } },
      });
      if (ok.count !== 1) throw Errors.paramInvalid('积分不足');
      const after = acc.points - cost;
      await tx.pointTransaction.create({
        data: {
          memberId: acc.id, userId,
          changeAmount: -cost, afterAmount: after,
          reason: 'exchange', note: `coupon:${templateId}`,
        },
      });
      return this.grantCouponInTx(tx, userId, templateId, 'exchange');
    });
    return { ok: true, couponId: coupon.id };
  }

  async listLevels() {
    const levels = await this.prisma.memberLevel.findMany({
      where: { isActive: 1 },
      orderBy: { threshold: 'asc' },
    });
    return levels.map((l: any) => ({
      id: l.id, name: l.name, threshold: l.threshold,
      discountRate: l.discountRate, benefits: l.benefits,
    }));
  }

  /** 后台手动发券（grantCouponInTx 的包装，operator 留痕走 coupon.operatorId） */
  async grantCouponForAdmin(tx: any, userId: number, templateId: number, operatorId: number) {
    return this.grantCouponInTx(tx, userId, templateId, 'manual', { operatorId });
  }
}
