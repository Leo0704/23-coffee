// 取消域：单单取消、整组取消、超时组自动取消、回滚辅助、取消回补。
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
    items: { productId: number; qty: number; stockDeducted?: number | null }[],
    reason: 'cancel-restore' | 'timeout-restore',
    tx?: Prisma.TransactionClient,
  ) {
    const run = async (t: Prisma.TransactionClient) => {
      // 预约单下单时没扣到店库存（stockDeducted=0），取消时不能回补，否则凭空多货。
      // 老订单字段缺失按 1 处理，保持旧行为。
      const restorable = items.filter((it) => Number(it.stockDeducted ?? 1) !== 0);
      await this.stock.restoreAllInTx(t, restorable, reason, order.id);
      // 会员免费杯：取消未付单 → 退回杯账户（按 used_order_id 找回，不靠数量猜）
      if ((order.freeCupCount ?? 0) > 0) {
        await t.freeCup.updateMany({
          where: { usedOrderId: order.id, status: 2 },
          data: { status: 1, usedOrderId: null, usedAt: null },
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

  // 混合单回滚：作废某张已建子单（未付款单置取消并回补其副作用）。
  // P0-3：翻转与回补同事务，失败整体回滚，不会出现「单已取消但库存没补」或反过来的半截状态。
  async cancelSubForRollback(orderId: number) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order || order.status !== 1) return;
    const items = (order.items || []).map((it: any) => ({ productId: it.productId, qty: it.qty, stockDeducted: it.stockDeducted }));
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
      const cancelItems = await tx.orderItem.findMany({ where: { orderId: order.id }, select: { productId: true, qty: true, stockDeducted: true } });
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
  async cancelGroup(userId: number, groupId: number, log?: { operatorType: number; operatorId?: number; note: string }) {
    const g = await this.loadGroup(groupId);
    if (!g || g.userId !== userId) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    return this.cancelGroupCore(g, log ?? { operatorType: 2, operatorId: userId, note: 'user-cancel' });
  }

  /** 后台取消整组：管理员入口不校验组归属，但仍校验组/子单状态与微信关单结果。 */
  async cancelGroupByAdmin(groupId: number, operatorId: number, reason?: string) {
    const g = await this.loadGroup(groupId);
    if (!g) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    return this.cancelGroupCore(g, { operatorType: 3, operatorId, note: reason || 'admin-cancel' });
  }

  /** 后台取消单张待付款单；组合子单自动转整组取消，避免只取消一半导致组金额漂移。 */
  async cancelByAdmin(operatorId: number, orderId: number, reason?: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (order.groupId) return this.cancelGroupByAdmin(order.groupId, operatorId, reason);
    if (order.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID, '只有待付款订单可以由后台取消；已付款订单请线下处理');
    if (!(await this.canCancelUnpaid(order))) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '订单已支付，请刷新后再看');
    }
    let done = false;
    try {
      done = await this.cancelUnpaidAtomically(order, 'cancel-restore', {
        operatorType: 3, operatorId, note: reason || 'admin-cancel',
      });
    } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'admin cancel failed, tx rolled back');
      throw new BizError(ErrorCode.VALIDATION_ERROR, '取消失败，请稍后重试');
    }
    if (!done) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    return { ok: true };
  }

  private loadGroup(groupId: number) {
    return this.prisma.orderGroup.findUnique({
      where: { id: groupId },
      include: { orders: { where: { deletedAt: null } } },
    });
  }

  private async cancelGroupCore(g: any, log: { operatorType: number; operatorId?: number; note: string }) {
    if (g.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    const subs = g.orders || [];
    // 组内任一子单已付款(2)/已完成(8) → 不能整组取消（需人工处理）。
    // 状态 10 的子单是「历史已单独取消」的脏数据（旧版 cancel 未拦 groupId 时留下的），
    // 视为已取消、允许继续整组取消；旧写法 `status !== 1` 会把它当成“已付”拦死，组永远取消不掉。
    if (subs.some((s: any) => s.status === 2 || s.status === 8)) throw new BizError(ErrorCode.VALIDATION_ERROR, '组合单已付款，不能取消；如有问题请联系店主');
    // P0-2：组合单的微信预支付单是用组号拉起的（payment.createJsapiGroup），所以必须按组号关。
    // 旧版只改本地状态、从不关微信单 → 组已取消而微信预支付单仍有效，顾客还能付，回调只能落账+人工退。
    const r = await this.payment.closeWxOrder(g.groupNo);
    if (r === 'paid') {
      // 已付款就不能本地取消。先主动查单补账（与单订单 canCancelUnpaid 同口径，settleWxTransaction 幂等），
      // 否则组会一直挂在待付款、每轮超时任务撞一次 ORDERPAID。消息含“已付款”：autoCancelExpiredGroups 据此静默跳过。
      const settled = await this.payment.queryAndSettle(g.groupNo);
      if (settled === 'settled') {
        logger.info({ groupId: g.id, groupNo: g.groupNo }, 'lost wx-callback settled by active query (group)');
      }
      throw new BizError(ErrorCode.VALIDATION_ERROR, '组合单已付款，不能取消；如有问题请联系店主');
    }
    // skip=接口异常不可信（不知道到底关没关、有没有付），拒绝本地取消，防“已取消又付款”
    if (r === 'skip') throw new BizError(ErrorCode.VALIDATION_ERROR, '支付状态确认失败，请稍后重试');
    try {
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        // 组置取消（条件更新做门闩）
        const r = await tx.orderGroup.updateMany({ where: { id: g.id, status: 1 }, data: { status: 10 } });
        if (r.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
        // 各子单取消 + 回补副作用。已是 10 的子单（历史已取消）跳过：
        // 重复回补会让库存凭空多出一份（超卖），改状态也无意义（不是本次取消造成的）。
        for (const s of subs) {
          if (s.status === 10) continue;
          const cancelItems = await tx.orderItem.findMany({ where: { orderId: s.id }, select: { productId: true, qty: true, stockDeducted: true } });
          const sr = await tx.order.updateMany({ where: { id: s.id, status: 1 }, data: { status: 10, cancelledAt: new Date() } });
          if (sr.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
          await this.releaseUnpaidSideEffects(s, cancelItems, 'cancel-restore', tx);
          // 单笔取消一直有状态日志；整组取消以前漏了，后台审计会出现“已被取消但没有任何记录”。
          await tx.orderStatusLog.create({
            data: {
              orderId: s.id, fromStatus: 1, toStatus: 10,
              operatorType: log.operatorType, operatorId: log.operatorId ?? null, note: log.note,
            },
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
   *  组置取消后若仍收到付款回调：款项落账并提醒店主核对（见 payment.journalUnexpectedPaymentGroup）。 */
  async autoCancelExpiredGroups(): Promise<number> {
    const cutoff = new Date(Date.now() - 15 * 60 * 1000);
    const groups = await this.prisma.orderGroup.findMany({
      where: { status: 1, createdAt: { lt: cutoff } },
    });
    let done = 0;
    for (const g of groups) {
      // 组内已有付款/完成子单 → 不能整组取消（需人工处理）。
      // 统计口径写死（2 已付 / 8 已完成），不用 `not: 1`：历史脏数据里被单独取消成 10 的子单
      // 会让 `not: 1` 恒为真，整组每轮被跳过 → 永远不超时取消、永久挂在待付。
      const paidSub = await this.prisma.order.count({ where: { groupId: g.id, status: { in: [2, 8] } } });
      if (paidSub > 0) continue;
      try {
        await this.cancelGroup(g.userId, g.id, { operatorType: 1, note: 'group-timeout' });
        done += 1;
      } catch (e: any) {
        // 竞态窗口内刚被支付（cancelGroup 内部子单 2/8 或组状态已抛错）：交给支付回调正常激活，非异常
        const msg: string = e?.message || '';
        if (msg.includes('已付款') || msg.includes('状态')) continue;
        logger.error({ groupId: g.id, err: msg }, 'group-expire cancel failed');
      }
    }
    return done;
  }
}
