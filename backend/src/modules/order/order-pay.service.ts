// 支付/收款域：JSAPI 预支付（单单/组）、收银台确认收款、0 元组激活。
// 从 order.service.ts 拆出（P1 重构：只搬家不改逻辑）。

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';
import { PaymentService } from '../payment/payment.service';
import { MaterialService } from '../material/material.service';
import { pickupCodeOnPay } from '../../common/utils/id';
import { getLogger } from '../../common/logger/logger';
import { isOwnerOrAdmin } from './order.helpers';
import { MembershipService } from '../membership/membership.service';
import { MEMBER } from '../membership/membership.constants';
import { QueueService } from '../../common/queue/queue.service';

const logger = getLogger('Order');

@Injectable()
export class OrderPayService {
  constructor(
    private prisma: PrismaService,
    private payment: PaymentService,
    private material: MaterialService,
    private membership: MembershipService,
    private queue: QueueService,
  ) {}

  async pay(userId: number, id: number) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (order.userId !== userId) throw new BizError(ErrorCode.PERMISSION_DENIED);
    if (order.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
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
    if (order.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    // 会员 9 折：折后价才需要扣（仅余额支付路径打折；paidAmount 记折后实付 → 积分/退款口径自动一致）
    const payRate = await this.membership.balancePayRate(userId);
    const amount = this.membership.discountedCents(order.finalAmount || 0, payRate);
    if (amount <= 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '该订单无需支付');
    // 快速失败（非事务）：余额明显不足先给友好提示，不开事务
    const me = await this.prisma.user.findUnique({ where: { id: userId }, select: { balance: true } });
    if ((me?.balance ?? 0) < amount) throw new BizError(ErrorCode.BALANCE_INSUFFICIENT);
    const tradeNo = `BAL${order.orderNo}`;
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // 幂等门门：status:1 才翻转；并发双击第二次事务失败回滚，不重复扣余额
      const u = await tx.order.updateMany({
        where: { id, status: 1 },
        data: { status: 2, payTime: new Date(), paidAmount: amount, payMethod: 2, pickupCode: pickupCodeOnPay(order.deliveryType) },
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
    try { await this.material.deductForOrder(id); } catch (e: any) {
      logger.error({ orderId: id, err: e?.message || e }, 'material.deductForOrder balance');
    }
    try { await this.membership.onOrderPaid(id); } catch (e: any) {
      logger.error({ orderId: id, err: e?.message || e }, 'member.onOrderPaid balance');
    }
    this.queue.enqueueNotify({ type: 'order-paid', orderId: id });
    return { ok: true, orderId: id };
  }

  /** 混合单组支付：微信只认组号一次付 */
  async payGroup(userId: number, groupId: number) {
    const g = await this.prisma.orderGroup.findUnique({ where: { id: groupId } });
    if (!g) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (g.userId !== userId) throw new BizError(ErrorCode.PERMISSION_DENIED);
    if (g.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    if ((g.finalAmount || 0) <= 0) {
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
    // 会员 9 折：折后价才需要扣（同 payWithBalance）
    const payRate = await this.membership.balancePayRate(userId);
    const amount = this.membership.discountedCents(g.finalAmount || 0, payRate);
    if (amount <= 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '该订单无需支付');
    const me = await this.prisma.user.findUnique({ where: { id: userId }, select: { balance: true } });
    if ((me?.balance ?? 0) < amount) throw new BizError(ErrorCode.BALANCE_INSUFFICIENT);
    const orders = await this.prisma.order.findMany({ where: { groupId: g.id, status: 1 } });
    if (!orders.length) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    // 待付子单合计必须=整组应付：防止个别子单已被取消/漂移时仍按全款扣余额（收全款少发货）
    // 会员 9 折时按折后口径比对（四舍五入都在同一函数，两边一致）
    const creditSum = this.membership.discountedCents(
      orders.reduce((a: number, o: any) => a + (Number(o.finalAmount) || 0), 0),
      payRate,
    );
    if (creditSum !== Number(amount)) throw new BizError(ErrorCode.ORDER_STATUS_INVALID, '订单状态已变化，请刷新后重试');
    const tradeNo = `BAL${g.groupNo}`;
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const u = await tx.orderGroup.updateMany({
        where: { id: groupId, status: 1 },
        data: { status: 2, payTime: new Date(), paidAmount: amount, payMethod: 2, payTradeNo: tradeNo },
      });
      if (u.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
      await this.membership.deductBalance(userId, amount, MEMBER.BALANCE_PAY, { orderId: orders[0].id, remark: '余额支付（混合单）' }, tx);
      // 子单 paidAmount 按折后分摊（与组级同一舍入口径：floor 均摊 + 余数补前几单），
      // 保证 Σ子单折后 = 组折后。否则退款按子单 paidAmount 退会退折前价、积分也按折前发。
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
        const r = await tx.order.updateMany({
          where: { id: order.id, status: 1 },
          data: {
            status: 2, payTime: new Date(), paidAmount: subPaid[i], payMethod: 2,
            pickupCode: pickupCodeOnPay(order.deliveryType),
          },
        });
        if (r.count !== 1) continue;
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
      try { await this.material.deductForOrder(order.id); } catch (e: any) {
        logger.error({ orderId: order.id, err: e?.message || e }, 'material.deductForOrder group-balance');
      }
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
        const r = await svc.order.updateMany({
          where: { id: s.id, status: 1 },
          data: { status: 2, payTime: new Date(), paidAmount: 0, payMethod, pickupCode: pickupCodeOnPay(s.deliveryType) },
        });
        if (r.count !== 1) continue;
        await svc.orderStatusLog.create({
          data: { orderId: s.id, fromStatus: 1, toStatus: 2, operatorType: 2, note: 'free-group' },
        });
        try {
          await this.material.deductForOrder(s.id);
        } catch (e: any) {
          logger.error({ orderId: s.id, err: e?.message || e }, 'group-free deduct');
        }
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
   * 出取货码 + 扣耗材。幂等：仅状态1能收款。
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
    const r = await this.prisma.order.updateMany({
      where: { id: order.id, status: 1 },
      data: { status: 2, payTime: new Date(), paidAmount: order.finalAmount, payMethod: 9, pickupCode: pickupCodeOnPay(order.deliveryType) },
    });
    if (r.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    await this.prisma.orderStatusLog.create({
      data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 3, operatorId: userId, note: 'admin-cash-collect' },
    });
    // 挂单期间已扣库存，此处只补耗材扣减（幂等）
    try {
      await this.material.deductForOrder(order.id);
    } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'admin-cash-collect material');
    }
    try { await this.membership.onOrderPaid(order.id); } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'member.onOrderPaid cash-collect');
    }
    return { ok: true };
  }
}
