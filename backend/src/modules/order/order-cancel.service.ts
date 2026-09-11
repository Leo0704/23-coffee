// 取消域：单单取消、整组取消、超时组自动取消、回滚辅助、退款回补。
// 从 order.service.ts 拆出（P1 重构：只搬家不改逻辑）。

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';
import { PaymentService } from '../payment/payment.service';
import { StockService } from '../stock/stock.service';
import { getLogger } from '../../common/logger/logger';

const logger = getLogger('Order');

@Injectable()
export class OrderCancelService {
  constructor(
    private prisma: PrismaService,
    private payment: PaymentService,
    private stock: StockService,
  ) {}

  /** 未付款取消 / 超时 / 关单日共用：回补固定库存 + 退券（产能规则已变更：下单不再占名额，无产能可回补）。
   *
   *  P0-3：传入 tx 时全部跑在该事务上（与订单状态翻转同生共死）；不传则自开一个事务把
   *  **全部条目一次性处理完**。两种都比旧实现强：旧版逐条 await、每条自开事务，
   *  3 件商品补到第 2 件报错 → 第 1 件已提交回库且不回滚 → 库存虚高→超卖。
   *  （扣减侧早已单事务化，回补侧漏了同一个改造。） */
  async releaseUnpaidSideEffects(
    order: any,
    items: { productId: number; qty: number }[],
    reason: 'cancel-restore' | 'timeout-restore',
    tx?: Prisma.TransactionClient,
  ) {
    const run = async (t: Prisma.TransactionClient) => {
      await this.stock.restoreAllInTx(t, items, reason, order.id);
      if (order.couponId) {
        await t.userCoupon.updateMany({
          where: { id: order.couponId, userId: order.userId, status: 2, usedOrderId: order.id },
          data: { status: 1, usedAt: null, usedOrderId: null },
        });
      }
    };
    if (tx) return run(tx);
    return this.prisma.$transaction((t: Prisma.TransactionClient) => run(t));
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

  /** 退款后的收尾（退款登记 / 撤销余额单 / 组单退款共三处调用）。
   *  ⚠️ 2026-09 业务决策（店主拍板）：已付款单实时打单，退款**不回补库存与耗材**。
   *  货已进制作流程，回补只会把账面做虚。原先在这里做的两件事：
   *    1) stock.restoreAllInTx(refund-restore) —— 已移除（不回补件数库存）
   *    2) material.restoreForOrder —— 已移除（不回补耗材）
   *  保留方法壳与幂等标记置位：materialRefunded 0→1 表示"本单退款收尾已处理"，
   *  对账与台账口径都以它为准。items 参数保留（调用方签名不变，也为将来改口径留位）。 */
  async restoreAfterPaidRefund(order: any, _items: { productId: number; qty: number }[]) {
    await this.prisma.order.updateMany({
      where: { id: order.id, materialRefunded: 0 },
      data: { materialRefunded: 1 },
    });
  }

  // 混合单回滚：作废某张已建子单（未付款单置取消并回补其副作用）。
  // P0-3：翻转与回补同事务，失败整体回滚，不会出现「单已取消但库存没补」或反过来的半截状态。
  async cancelSubForRollback(orderId: number) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order || order.status !== 1) return;
    const items = (order.items || []).map((it: any) => ({ productId: it.productId, qty: it.qty }));
    try {
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const r = await tx.order.updateMany({ where: { id: orderId, status: 1 }, data: { status: 10, cancelledAt: new Date() } });
        if (r.count !== 1) return; // 已被其他路径处理，静默跳过
        await this.releaseUnpaidSideEffects(order, items, 'cancel-restore', tx);
      });
    } catch (e: any) {
      logger.error({ orderId, err: e?.message || e }, 'group-rollback release-failed');
    }
  }

  /** P0-3：取消一张未付款单并回补副作用，全部在**一个事务**内完成。
   *  门闩（status 1→10 条件更新）抢不到则整笔空跑，返回 false。
   *  超时任务、关单批处理、用户手动取消三条路径共用本方法，消除以手抄的「先提交状态、再逐条回补」。
   *  旧写法在回补中途失败时，已提交回库的库存不会跟着订单状态回退 → 凭空多货 → 超卖。 */
  async cancelUnpaidAtomically(
    order: any,
    reason: 'cancel-restore' | 'timeout-restore',
    log: { operatorType: number; operatorId?: number; note: string },
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const r = await tx.order.updateMany({
        where: { id: order.id, status: 1 },
        data: { status: 10, cancelledAt: new Date() },
      });
      if (r.count !== 1) return false;
      const cancelItems = await tx.orderItem.findMany({ where: { orderId: order.id }, select: { productId: true, qty: true } });
      await this.releaseUnpaidSideEffects(order, cancelItems, reason, tx);
      await tx.orderStatusLog.create({
        data: {
          orderId: order.id, fromStatus: 1, toStatus: 10,
          operatorType: log.operatorType, operatorId: log.operatorId ?? null, note: log.note,
        },
      });
      return true;
    });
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
    // P0-3 单事务化：抢占状态 + 回补库存 + 退券 + 状态日志 全部同一事务（见 cancelUnpaidAtomically）。
    // 旧实现是「先提交状态翻转→再逐条回补→失败则手工把状态改回 1」，那个补偿只回滚状态、
    // 回滚不了已经逐条提交出去的库存，结果是订单回到待付款而库存白多几件→超卖。
    // 同事务后不再需要补偿：任何一步失败，整笔自然回滚，下轮重试会完整重走。
    let done = false;
    try {
      done = await this.cancelUnpaidAtomically(order, 'cancel-restore', {
        operatorType: 2, operatorId: userId, note: reason || 'cancel',
      });
    } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'cancel failed, tx rolled back');
      throw new BizError(ErrorCode.VALIDATION_ERROR, '取消失败，请稍后重试');
    }
    if (!done) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    return { ok: true };
  }

  /** 取消整个组合单（未付款）：组内全部子单置取消 + 回补副作用。
   *  P0-3：旧版逐子单 try/catch 吞错（失败只记日志），会留下「组已取消但子单仍待付款、
   *  库存也没回补」的孤儿单；现整组一事务，任一子单失败则全组回滚，交超时任务下轮重走。 */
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
    try {
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        // 组置取消（条件更新做门闩）
        const r = await tx.orderGroup.updateMany({ where: { id: g.id, status: 1 }, data: { status: 10 } });
        if (r.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
        // 各子单取消 + 回补副作用
        for (const s of subs) {
          const cancelItems = await tx.orderItem.findMany({ where: { orderId: s.id }, select: { productId: true, qty: true } });
          const sr = await tx.order.updateMany({ where: { id: s.id, status: 1 }, data: { status: 10, cancelledAt: new Date() } });
          if (sr.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
          await this.releaseUnpaidSideEffects(s, cancelItems, 'cancel-restore', tx);
        }
        // 退券（整组退）。归属校验：只归还仍绑定本组第一张子单的券，防与用户新单并发占用串单
        if (g.couponId) {
          const firstSub = await tx.order.findFirst({ where: { groupId: g.id }, orderBy: { id: 'asc' }, select: { id: true } });
          const where: any = { id: g.couponId, userId, status: 2 };
          if (firstSub) where.usedOrderId = firstSub.id;
          await tx.userCoupon.updateMany({
            where,
            data: { status: 1, usedAt: null, usedOrderId: null },
          });
        }
      });
    } catch (e: any) {
      if (e instanceof BizError) throw e;
      logger.error({ groupId: g.id, err: e?.message || e }, 'group-cancel failed, tx rolled back');
      throw new BizError(ErrorCode.VALIDATION_ERROR, '取消失败，请稍后重试');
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
