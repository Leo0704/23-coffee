// 支付/收款域：JSAPI 预支付（单单/组）、收银台确认收款、0 元组激活。
// 从 order.service.ts 拆出（P1 重构：只搬家不改逻辑）。

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';
import { PaymentService } from '../payment/payment.service';
import { getLogger } from '../../common/logger/logger';
import { genUniquePickupCode, isOwnerOrAdmin } from './order.helpers';
import { MembershipService } from '../membership/membership.service';
import { MEMBER } from '../membership/membership.constants';
import { QueueService } from '../../common/queue/queue.service';

const logger = getLogger('Order');

@Injectable()
export class OrderPayService {
  constructor(
    private prisma: PrismaService,
    private payment: PaymentService,
    private membership: MembershipService,
    private queue: QueueService,
  ) {}

  // 待付款订单 15 分钟过期（与超时自动取消任务同一窗口）：任务还没扫到时，支付入口自己先拦，
  // 不再让取餐时段已过的单靠「任务恰好没跑」还能付成。
  private assertPayableNotExpired(createdAt: any) {
    if (!createdAt) return;
    const ageMs = Date.now() - new Date(createdAt).getTime();
    if (ageMs > 15 * 60 * 1000) throw new BizError(ErrorCode.ORDER_STATUS_INVALID, '订单已过期，请刷新后重新下单');
  }

  // 余额支付前先关掉同单号的微信预支付单：顾客若先拉起微信支付页、再改用余额付成功，
  // 不关单的话微信页稍后还能再付一笔（真实双扣，只能靠人工处理）。关单结果：
  // paid=微信已付（立刻主动查单补账并拒绝余额支付）；skip=状态不可信，拒绝本地支付防双付。
  private async closeWxBeforeBalancePay(outTradeNo: string) {
    const r = await this.payment.closeWxOrder(outTradeNo);
    if (r === 'paid') {
      await this.payment.queryAndSettle(outTradeNo);
      throw new BizError(ErrorCode.VALIDATION_ERROR, '订单已支付，请刷新后再看');
    }
    if (r === 'skip') throw new BizError(ErrorCode.VALIDATION_ERROR, '支付状态确认失败，请稍后重试');
  }

  async pay(userId: number, id: number) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (order.userId !== userId) throw new BizError(ErrorCode.PERMISSION_DENIED);
    // 组合单的子单没有独立支付：单付一张会让组仍待付款，组支付回调金额对不上 → 整组异常到账
    if (order.groupId) throw new BizError(ErrorCode.VALIDATION_ERROR, '组合单需整组支付，不能单独支付子单');
    if (order.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    this.assertPayableNotExpired((order as any).createdAt);
    if ((order.finalAmount || 0) <= 0) {
      return { orderId: order.id, payParams: null as any, pickupCodePreview: order.pickupCode || null };
    }
    // 余额够时前端走 /pay-balance（独立接口：扣余额+流水同事务）；这里只负责微信 JSAPI 预支付
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.openid) throw new BizError(ErrorCode.WX_SESSION_KEY_ERROR);
    const { payParams } = await this.payment.createJsapiOrder(order.id, user.openid);
    return { orderId: order.id, payParams, pickupCodePreview: null };
  }

  /** 余额支付单笔：订单翻转 + 原子扣余额 + 状态日志 + 支付流水 全在同一个事务，
   *  杜绝「单已付款但余额未扣」。事务后再跑会员副作用/扣料/通知（各自幂等，失败不阻断支付）。 */
  async payWithBalance(userId: number, id: number) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (order.userId !== userId) throw new BizError(ErrorCode.PERMISSION_DENIED);
    // 同 pay：组合单子单只能整组支付
    if (order.groupId) throw new BizError(ErrorCode.VALIDATION_ERROR, '组合单需整组支付，不能单独支付子单');
    if (order.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    this.assertPayableNotExpired((order as any).createdAt);
    // 会员权益（立减/免费杯）已经在下单定价里扣过，支付环节不再打折，按 finalAmount 扣款。
    const amount = Math.max(0, order.finalAmount || 0);
    if (amount <= 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '该订单无需支付');
    // 快速失败（非事务）：余额明显不足先给友好提示，不开事务
    const me = await this.prisma.user.findUnique({ where: { id: userId }, select: { balance: true } });
    if ((me?.balance ?? 0) < amount) throw new BizError(ErrorCode.BALANCE_INSUFFICIENT);
    await this.closeWxBeforeBalancePay(order.orderNo);
    const tradeNo = `BAL${order.orderNo}`;
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const pickupCode = await genUniquePickupCode(tx, order.shopId, order.pickupDate, order.deliveryType);
      // 幂等门门：status:1 才翻转；并发双击第二次事务失败回滚，不重复扣余额
      const u = await tx.order.updateMany({
        where: { id, status: 1 },
        data: { status: 2, payTime: new Date(), paidAmount: amount, payMethod: 2, pickupCode },
      });
      if (u.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
      await this.membership.deductBalance(userId, amount, MEMBER.BALANCE_PAY, { orderId: id, remark: '余额支付' }, tx);
      await tx.orderStatusLog.create({
        data: { orderId: id, fromStatus: 1, toStatus: 2, operatorType: 2, operatorId: userId, note: 'balance-pay' },
      });
      // 支付流水：对账/看板按它认余额收入（tradeNo 唯一约束兑底并发）
      await tx.paymentTransaction.upsert({
        where: { tradeNo },
        create: { orderId: id, userId, type: 1, amount, tradeNo, status: 2, finishedAt: new Date() },
        update: { status: 2, finishedAt: new Date() },
      });
    });
    try { await this.membership.onOrderPaid(id); } catch (e: any) {
      logger.error({ orderId: id, err: e?.message || e }, 'member.onOrderPaid balance');
    }
    this.queue.enqueueNotify({ type: 'order-paid', orderId: id });
    return { ok: true, orderId: id };
  }

  /** 组内待付子单合计必须=整组应付：子单被单独取消/漂移后仍按整组金额收款 = 收全款少发货。
   *  余额路径保留自己原有的空列表校验（错误文案不变），这里抽出来给微信预支付复用。 */
  private assertGroupAmountMatches(orders: any[], finalAmount: number | null | undefined) {
    const creditSum = orders.reduce((a: number, o: any) => a + (Number(o.finalAmount) || 0), 0);
    if (!orders.length || creditSum !== Number(finalAmount)) {
      throw new BizError(ErrorCode.ORDER_STATUS_INVALID, '订单状态已变化，请刷新后重试');
    }
  }

  /** 混合单组支付：微信只认组号一次付 */
  async payGroup(userId: number, groupId: number) {
    const g = await this.prisma.orderGroup.findUnique({ where: { id: groupId } });
    if (!g) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (g.userId !== userId) throw new BizError(ErrorCode.PERMISSION_DENIED);
    if (g.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    this.assertPayableNotExpired((g as any).createdAt);
    // 拉预支付前先校验待付子单合计：否则按整组金额收钱、实际只有部分子单可激活
    const orders = await this.prisma.order.findMany({ where: { groupId: g.id, status: 1 } });
    this.assertGroupAmountMatches(orders, g.finalAmount);
    if ((g.finalAmount || 0) <= 0) {
      // 0 元组卡在半截激活时靠这里自救：直接整组激活（以前只返回空参数、入口成死端）
      await this.activateGroupAsPaid(g.id, 0, null);
      return { groupId: g.id, payParams: null as any, pickupCodePreview: null as string | null };
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.openid) throw new BizError(ErrorCode.WX_SESSION_KEY_ERROR);
    const { payParams } = await this.payment.createJsapiGroup(g.id, user.openid);
    return { groupId: g.id, payParams, pickupCodePreview: null };
  }

  /** 混合单组余额支付：整组扣一次余额，组内待付子单一并激活（与微信组回调同口径）。 */
  async payGroupWithBalance(userId: number, groupId: number) {
    const g = await this.prisma.orderGroup.findUnique({ where: { id: groupId } });
    if (!g) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (g.userId !== userId) throw new BizError(ErrorCode.PERMISSION_DENIED);
    if (g.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    this.assertPayableNotExpired((g as any).createdAt);
    // 会员权益已在下单定价里扣过，余额支付不再二次打折。
    const amount = Math.max(0, g.finalAmount || 0);
    if (amount <= 0) {
      await this.activateGroupAsPaid(g.id, 0, null);
      return { ok: true, groupId };
    }
    const me = await this.prisma.user.findUnique({ where: { id: userId }, select: { balance: true } });
    if ((me?.balance ?? 0) < amount) throw new BizError(ErrorCode.BALANCE_INSUFFICIENT);
    const orders = await this.prisma.order.findMany({ where: { groupId: g.id, status: 1 } });
    if (!orders.length) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    // 待付子单合计必须=整组应付：防止个别子单已被取消/漂移时仍按全款扣余额（收全款少发货）
    this.assertGroupAmountMatches(orders, amount);
    await this.closeWxBeforeBalancePay(g.groupNo);
    const tradeNo = `BAL${g.groupNo}`;
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const u = await tx.orderGroup.updateMany({
        where: { id: groupId, status: 1 },
        data: { status: 2, payTime: new Date(), paidAmount: amount, payMethod: 2, payTradeNo: tradeNo },
      });
      if (u.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
      await this.membership.deductBalance(userId, amount, MEMBER.BALANCE_PAY, { orderId: orders[0].id, remark: '余额支付（混合单）' }, tx);
      // 子单 paidAmount 按折后分摊（与组级同一舍入口径：floor 均摊 + 余数补前几单），
      // 保证 Σ子单折后 = 组折后；异常到账/对账时按子单 paidAmount 核对，金额不会对不上。
      const subBase = orders.map((o: any) => Number(o.finalAmount) || 0);
      const subBaseSum = subBase.reduce((a: number, b: number) => a + b, 0) || 1;
      const subPaid: number[] = subBase.map((b: number) => Math.floor((b / subBaseSum) * amount));
      let rem = amount - subPaid.reduce((a: number, b: number) => a + b, 0);
      for (let i = 0; i < subPaid.length && rem > 0; i++) {
        const add = Math.min(subBase[i] - subPaid[i], rem);
        subPaid[i] += add;
        rem -= add;
      }
      for (let i = 0; i < orders.length; i++) {
        const order = orders[i];
        const pickupCode = await genUniquePickupCode(tx, order.shopId, order.pickupDate, order.deliveryType);
        const r = await tx.order.updateMany({
          where: { id: order.id, status: 1 },
          data: {
            status: 2, payTime: new Date(), paidAmount: subPaid[i], payMethod: 2,
            pickupCode,
          },
        });
        // 组已置已付、余额已扣，这里再跳过就会留下“组已付但该子单仍待付款”的孤儿单；
        // 直接抛错让整个事务回滚（组状态/余额/流水一起回退），用户刷新后重试。
        if (r.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID, '订单状态已变化，请刷新后重试');
        await tx.orderStatusLog.create({
          data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 2, operatorId: userId, note: 'balance-pay-group' },
        });
      }
      // 一笔组级支付流水（挂第一子单，金额=整组；对账/看板按它认余额收入）
      await tx.paymentTransaction.upsert({
        where: { tradeNo },
        create: { orderId: orders[0].id, userId, type: 1, amount, tradeNo, status: 2, finishedAt: new Date() },
        update: { status: 2, finishedAt: new Date() },
      });
    });
    for (const order of orders) {
      try { await this.membership.onOrderPaid(order.id); } catch (e: any) {
        logger.error({ orderId: order.id, err: e?.message || e }, 'member.onOrderPaid group-balance');
      }
      this.queue.enqueueNotify({ type: 'order-paid', orderId: order.id });
    }
    return { ok: true, groupId };
  }

  /** 组级“视为已支付”激活（0元单用）：组置已付 + 子单全置已付出码 + 扣料（各自幂等） */
  async activateGroupAsPaid(groupId: number, payMethod: number, tradeNo: string | null) {
    const svc = this.prisma;
    const g = await svc.orderGroup.findUnique({ where: { id: groupId } });
    if (!g || g.status !== 1) return;
    await svc.orderGroup.updateMany({ where: { id: groupId, status: 1 }, data: { status: 2, payTime: new Date(), paidAmount: 0, payMethod, payTradeNo: tradeNo } });
    const subs = await svc.order.findMany({ where: { groupId, status: 1 } });
    for (const s of subs) {
      try {
        const pickupCode = await genUniquePickupCode(svc, s.shopId, s.pickupDate, s.deliveryType);
        const r = await svc.order.updateMany({
          where: { id: s.id, status: 1 },
          data: { status: 2, payTime: new Date(), paidAmount: 0, payMethod, pickupCode },
        });
        if (r.count !== 1) continue;
        await svc.orderStatusLog.create({
          data: { orderId: s.id, fromStatus: 1, toStatus: 2, operatorType: 2, note: 'free-group' },
        });
        try { await this.membership.onOrderPaid(s.id); } catch (e: any) {
          logger.error({ orderId: s.id, err: e?.message || e }, 'member.onOrderPaid free-group');
        }
      } catch (e: any) {
        logger.error({ orderId: s.id, err: e?.message || e }, 'group-free activate');
      }
    }
  }

  /**
   * 收银台「确认收款」：把挂单（先打印后收款、状态1）置为已付款（payMethod=9 线下现金），
   * 出取货码。幂等：仅状态1能收款。
   */
  async confirmCashCollect(userId: number, id: number) {
    const order = await this.prisma.order.findUnique({ where: { id }, include: { user: { select: { role: true } } } });
    if (!order) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    await isOwnerOrAdmin(this.prisma, userId, order.shopId);
    if (order.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    const log = await this.prisma.orderStatusLog.findFirst({
      where: { orderId: order.id, note: 'admin-cash-hold' },
    });
    if (!log) throw new BizError(ErrorCode.ORDER_STATUS_INVALID); // 非收银台挂单（普通顾客待付款单）不在此收款
    const pickupCode = await genUniquePickupCode(this.prisma, order.shopId, order.pickupDate, order.deliveryType);
    const r = await this.prisma.order.updateMany({
      where: { id: order.id, status: 1 },
      data: { status: 2, payTime: new Date(), paidAmount: order.finalAmount, payMethod: 9, pickupCode },
    });
    if (r.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    await this.prisma.orderStatusLog.create({
      data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 3, operatorId: userId, note: 'admin-cash-collect' },
    });
    try { await this.membership.onOrderPaid(order.id); } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'member.onOrderPaid cash-collect');
    }
    return { ok: true };
  }
}
