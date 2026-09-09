// 支付/收款域：JSAPI 预支付（单单/组）、收银台确认收款、0 元组激活。
// 从 order.service.ts 拆出（P1 重构：只搬家不改逻辑）。

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { PaymentService } from '../payment/payment.service';
import { MaterialService } from '../material/material.service';
import { pickupCodeOnPay } from '../../common/utils/id';
import { Errors } from '../../common/utils/business';
import { getLogger } from '../../common/logger/logger';
import { isOwnerOrAdmin } from './order.helpers';
import { MembershipService } from '../membership/membership.service';

const logger = getLogger('Order');

@Injectable()
export class OrderPayService {
  constructor(
    private prisma: PrismaService,
    private payment: PaymentService,
    private material: MaterialService,
    private membership: MembershipService,
  ) {}

  async pay(userId: number, id: number) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw Errors.orderNotFound();
    if (order.userId !== userId) throw Errors.noPermission();
    if (order.status !== 1) throw Errors.orderStatus();
    if ((order.finalAmount || 0) <= 0) {
      return { orderId: order.id, payParams: null, pickupCodePreview: order.pickupCode || null };
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.openid) throw Errors.wxApiError();
    const { payParams } = await this.payment.createJsapiOrder(order.id, user.openid);
    return { orderId: order.id, payParams, pickupCodePreview: null };
  }

  /** 混合单组支付：微信只认组号一次付 */
  async payGroup(userId: number, groupId: number) {
    const g = await this.prisma.orderGroup.findUnique({ where: { id: groupId } });
    if (!g) throw Errors.orderNotFound();
    if (g.userId !== userId) throw Errors.noPermission();
    if (g.status !== 1) throw Errors.orderStatus();
    if ((g.finalAmount || 0) <= 0) {
      return { groupId: g.id, payParams: null, pickupCodePreview: null };
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.openid) throw Errors.wxApiError();
    const { payParams } = await this.payment.createJsapiGroup(g.id, user.openid);
    return { groupId: g.id, payParams, pickupCodePreview: null };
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
      } catch (e: any) {
        logger.error({ orderId: s.id, err: e?.message || e }, 'group-free activate');
      }
    }
    await this.membership.emitPaid({ groupId });
  }

  /**
   * 收银台「确认收款」：把挂单（先打印后收款、状态1）置为已付款（payMethod=9 线下现金），
   * 出取货码 + 扣耗材。幂等：仅状态1能收款。
   */
  async confirmCashCollect(userId: number, id: number) {
    const order = await this.prisma.order.findUnique({ where: { id }, include: { user: { select: { role: true } } } });
    if (!order) throw Errors.orderNotFound();
    await isOwnerOrAdmin(this.prisma, userId, order.shopId);
    if (order.status !== 1) throw Errors.orderStatus();
    const log = await this.prisma.orderStatusLog.findFirst({
      where: { orderId: order.id, note: 'admin-cash-hold' },
    });
    if (!log) throw Errors.orderStatus(); // 非收银台挂单（普通顾客待付款单）不在此收款
    const r = await this.prisma.order.updateMany({
      where: { id: order.id, status: 1 },
      data: { status: 2, payTime: new Date(), paidAmount: order.finalAmount, payMethod: 9, pickupCode: pickupCodeOnPay(order.deliveryType) },
    });
    if (r.count !== 1) throw Errors.orderStatus();
    await this.prisma.orderStatusLog.create({
      data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 3, operatorId: userId, note: 'admin-cash-collect' },
    });
    // 挂单期间已扣库存，此处只补耗材扣减（幂等）
    try {
      await this.material.deductForOrder(order.id);
    } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'admin-cash-collect material');
    }
    await this.membership.emitPaid({ orderId: order.id });
    return { ok: true };
  }
}
