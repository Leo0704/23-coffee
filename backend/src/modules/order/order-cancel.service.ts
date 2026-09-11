// 取消域：单单取消、整组取消、超时组自动取消、回滚辅助、退款回补。
// 从 order.service.ts 拆出（P1 重构：只搬家不改逻辑）。

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';
import { PaymentService } from '../payment/payment.service';
import { MaterialService } from '../material/material.service';
import { StockService } from '../stock/stock.service';
import { getLogger } from '../../common/logger/logger';

const logger = getLogger('Order');

@Injectable()
export class OrderCancelService {
  constructor(
    private prisma: PrismaService,
    private payment: PaymentService,
    private material: MaterialService,
    private stock: StockService,
  ) {}

  /** 未付款取消 / 超时 / 关单日共用：回补固定库存（产能规则已变更：下单不再占名额，无产能可回补）。 */
  async releaseUnpaidSideEffects(
    order: any,
    items: { productId: number; qty: number }[],
    reason: 'cancel-restore' | 'timeout-restore',
  ) {
    await this.restoreStock(items, reason, order.id);
    if (order.couponId) {
      await this.prisma.userCoupon.updateMany({
        where: { id: order.couponId, userId: order.userId, status: 2, usedOrderId: order.id },
        data: { status: 1, usedAt: null, usedOrderId: null },
      });
    }
  }

  /** 关微信预支付单；skip（接口异常不可信）时拒绝本地取消，防"已取消又付款"。 */
  async canCancelUnpaid(order: any): Promise<boolean> {
    const r = await this.payment.closeWxOrder(order.orderNo);
    if (r === 'paid') {
      // P0-2：拿到 paid 不再只是“拒绝取消然后什么都不做”。那等于把单子挂在半空：
      // 每轮超时任务撞一次 ORDERPAID、永不收敛，而顾客的钱已经扣了。立刻主动查一次单，
      // 把这笔钱按正常入账流程补上（与回调共用 settleWxTransaction，幂等不会重复入账）。
      // 查不动（unknown）则保持现状：单子仍留待付款，下轮再试；无论补账成败，钱已付就不能本地取消。
      const settled = await this.payment.queryAndSettle(order.orderNo);
      if (settled === 'settled') {
        logger.info({ orderId: order.id, orderNo: order.orderNo }, 'lost wx-callback settled by active query');
      }
      return false;
    }
    return r !== 'skip';
  }

  /** 已付款后退款：回补固定库存 + 配方耗材（产能规则已变更：下单不再占名额，无产能可回补）。
   *  仅在人工退款「货未交付」路径调用；status8 售后退不改库存也不退料，口径一致。 */
  async restoreAfterPaidRefund(order: any, items: { productId: number; qty: number }[]) {
    await this.restoreStock(items, 'refund-restore', order.id);
    await this.material.restoreForOrder(order.id);
  }

  // 将有件数的商品库存加回（取消/退款时调用）。没填件数的不处理。
  private async restoreStock(items: { productId: number; qty: number }[], reason: 'cancel-restore' | 'refund-restore' | 'timeout-restore', orderId?: number) {
    for (const it of items) {
      await this.stock.restore(it.productId, it.qty, reason, orderId);
    }
  }

  // 混合单回滚：作废某张已建子单（未付款单置取消并回滚其副作用，静默安全）
  async cancelSubForRollback(orderId: number) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order || order.status !== 1) return;
    await this.prisma.order.update({ where: { id: orderId }, data: { status: 10, cancelledAt: new Date() } });
    const items = (order.items || []).map((it: any) => ({ productId: it.productId, qty: it.qty }));
    try {
      await this.releaseUnpaidSideEffects(order, items, 'cancel-restore');
    } catch (e: any) {
      logger.error({ orderId, err: e?.message || e }, 'group-rollback release-failed');
    }
  }

  async cancel(userId: number, id: number, reason?: string) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (order.userId !== userId) throw new BizError(ErrorCode.PERMISSION_DENIED);
    // 组合单的子单没有独立支付：单独取消会破坏组金额（组永远无法整组取消），必须整组维度取消
    if (order.groupId) throw new BizError(ErrorCode.VALIDATION_ERROR, '组合订单需整组取消，请在订单列表里对组合单操作');
    if (order.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    if (!(await this.canCancelUnpaid(order))) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '订单已支付，请刷新后再看');
    }
    // 原子抢占：只有状态仍为 1 时才能取消，并发双击第二次抢不到，库存只回补一次
    const r = await this.prisma.order.updateMany({
      where: { id: order.id, status: 1 },
      data: { status: 10, cancelledAt: new Date() },
    });
    if (r.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    const cancelItems = await this.prisma.orderItem.findMany({ where: { orderId: order.id }, select: { productId: true, qty: true } });
    // 回补失败自愈：恢复为待付款状态（门闩已抢，不会再被并发支付），下轮超时任务/用户重试会完整重走，
    // 避免“订单已置取消但库存永久丢失且无人补跑”
    try {
      await this.releaseUnpaidSideEffects(order, cancelItems, 'cancel-restore');
    } catch (e: any) {
      await this.prisma.order.updateMany({
        where: { id: order.id, status: 10 },
        data: { status: 1, cancelledAt: null },
      });
      logger.error({ orderId: order.id, err: e?.message || e }, 'cancel restore-failed rollback-to-1');
      throw new BizError(ErrorCode.VALIDATION_ERROR, '取消失败，请稍后重试');
    }
    await this.prisma.orderStatusLog.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: 10, operatorType: 2, operatorId: userId, note: reason || 'cancel' },
    });
    return { ok: true };
  }

  /** 取消整个组合单（未付款）：组内全部子单置取消 + 回补副作用。 */
  async cancelGroup(userId: number, groupId: number) {
    const g = await this.prisma.orderGroup.findUnique({
      where: { id: groupId },
      include: { orders: { where: { deletedAt: null } } },
    });
    if (!g || g.userId !== userId) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (g.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    const subs = g.orders || [];
    // 组内任一子单已付款/已完成 → 不能整组取消（只能走退款）
    if (subs.some((s: any) => s.status !== 1)) throw new BizError(ErrorCode.VALIDATION_ERROR, '组合单已付款，不能取消；如需退款请联系店主');
    // 组置取消
    const r = await this.prisma.orderGroup.updateMany({ where: { id: g.id, status: 1 }, data: { status: 10 } });
    if (r.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    // 各子单取消 + 回补副作用
    for (const s of subs) {
      try {
        const cancelItems = await this.prisma.orderItem.findMany({ where: { orderId: s.id }, select: { productId: true, qty: true } });
        await this.releaseUnpaidSideEffects(s, cancelItems, 'cancel-restore');
        await this.prisma.order.update({ where: { id: s.id }, data: { status: 10, cancelledAt: new Date() } });
      } catch (e: any) {
        logger.error({ orderId: s.id, err: e?.message || e }, 'group-cancel sub-failed');
      }
    }
    // 退券（整组退）。归属校验：只归还仍绑定本组第一张子单的券，防与用户新单并发占用串单
    if (g.couponId) {
      try {
        const firstSub = await this.prisma.order.findFirst({
          where: { groupId: g.id },
          orderBy: { id: 'asc' },
          select: { id: true },
        });
        const where: any = { id: g.couponId, userId, status: 2 };
        if (firstSub) where.usedOrderId = firstSub.id;
        await this.prisma.userCoupon.updateMany({
          where,
          data: { status: 1, usedAt: null, usedOrderId: null },
        });
      } catch (e: any) {
        logger.error({ groupId: g.id, err: e?.message || e }, 'group-cancel coupon-restore-failed');
      }
    }
    return { ok: true };
  }

  /** 定时任务：超时未付(>15min)的混合组 → 整组取消（子单回补）。
   *  组子单不交给单订单超时任务逐个取消（见 job.service），统一按组一次性处理；
   *  组置取消后若仍收到付款回调：线上无退款通道——款项落账并提醒店主人工退款（见 payment.journalManualRefundableGroup）。 */
  async autoCancelExpiredGroups(): Promise<number> {
    const cutoff = new Date(Date.now() - 15 * 60 * 1000);
    const groups = await this.prisma.orderGroup.findMany({
      where: { status: 1, createdAt: { lt: cutoff } },
    });
    let done = 0;
    for (const g of groups) {
      // 组内已有付款/完成子单 → 不能整组取消（走退款范畴）
      const paidSub = await this.prisma.order.count({ where: { groupId: g.id, status: { not: 1 } } });
      if (paidSub > 0) continue;
      try {
        await this.cancelGroup(g.userId, g.id);
        done += 1;
      } catch (e: any) {
        // 竞态窗口内刚被支付（cancelGroup 内部 status!==1 抛错）：交给支付回调正常激活，非异常
        const msg: string = e?.message || '';
        if (msg.includes('已付款') || msg.includes('状态')) continue;
        logger.error({ groupId: g.id, err: msg }, 'group-expire cancel failed');
      }
    }
    return done;
  }
}
