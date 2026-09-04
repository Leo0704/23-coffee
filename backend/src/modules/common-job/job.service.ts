import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { NotificationService } from '../notification/notification.service';
import { QueueService } from '../../common/queue/queue.service';
import { PaymentService } from '../payment/payment.service';
import { MemberService } from '../member/member.service';
import { OrderService } from '../order/order.service';

@Injectable()
export class JobService implements OnModuleInit {
  private readonly logger = new Logger('Job');

  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private notif: NotificationService,
    private queue: QueueService,
    private payment: PaymentService,
    private member: MemberService,
    private orders: OrderService,
  ) {}

  onModuleInit() {}

  /** 每天北京时间 0:05：给「3 天后过生日」的会员发全场 88 折券 */
  @Cron('5 0 * * *', { timeZone: 'Asia/Shanghai' })
  async issueBirthdayCoupons() {
    try {
      const n = await this.member.issueBirthdayCoupons();
      if (n) this.logger.log(`birthday coupons: ${n}`);
    } catch (e: any) {
      this.logger.error(`birthday coupons failed: ${e?.message || e}`);
    }
  }

  /** 每天北京时间 1:10：积分满 12 个月 FIFO 过期 */
  @Cron('10 1 * * *', { timeZone: 'Asia/Shanghai' })
  async expireStalePoints() {
    try {
      const n = await this.member.expireStalePoints();
      if (n) this.logger.log(`points expired: ${n}`);
    } catch (e: any) {
      this.logger.error(`points expire failed: ${e?.message || e}`);
    }
  }

  @Cron('*/2 * * * *')
  async cancelUnpaidOrders() {
    const cutoff = new Date(Date.now() - 15 * 60 * 1000);
    const orders = await (this.prisma as any).order.findMany({
      where: { status: 1, createdAt: { lt: cutoff } },
      include: { items: true },
    });
    let cancelled = 0;
    for (const o of orders) {
      if (!(await this.orders.canCancelUnpaid(o))) continue;
      // 条件更新：只有仍是待付款状态才取消，防与用户手动取消/支付回调并发导致重复回补
      const r = await (this.prisma as any).order.updateMany({
        where: { id: o.id, status: 1 },
        data: { status: 10, cancelledAt: new Date() },
      });
      if (r.count !== 1) continue;
      await this.orders.releaseUnpaidSideEffects(o, o.items, 'timeout-restore');
      await (this.prisma as any).orderStatusLog.create({ data: { orderId: o.id, fromStatus: 1, toStatus: 10, operatorType: 1, note: 'auto-cancel' } });
      cancelled += 1;
    }
    if (cancelled) this.logger.log(`auto-cancelled ${cancelled} unpaid orders`);
  }

  @Cron('*/5 * * * *')
  async remindAndRefundTimeout() {
    const remindCutoff = new Date(Date.now() - 30 * 60 * 1000);
    const refundCutoff = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const remind = await (this.prisma as any).order.findMany({ where: { status: 2, payTime: { lt: remindCutoff, gt: refundCutoff } } });
    for (const o of remind) {
      const nx = await this.redis.raw.set(`order:remind:${o.id}`, '1', 'EX', 2 * 60 * 60, 'NX');
      if (!nx) continue;
      await this.notif.push(o.userId, 1, '订单等待接单', '请耐心等待咖啡师接单', `/pages/order/detail?id=${o.id}`);
    }
    const refund = await (this.prisma as any).order.findMany({ where: { status: 2, payTime: { lt: refundCutoff } }, include: { items: true } });
    for (const o of refund) {
      // 真调微信退款（固定 out_refund_no 幂等），成功后才改订单状态；单笔失败不影响其他订单
      try {
        await this.payment.createRefund(o.id, o.finalAmount);
      } catch (e: any) {
        this.logger.error(`auto-refund order ${o.id} failed: ${e?.message || e}`);
        continue;
      }
      // 条件更新：只有仍处于已支付未接单状态才自动退款，防与人工操作并发重复回补
      const r = await (this.prisma as any).order.updateMany({
        where: { id: o.id, status: 2 },
        data: { status: 9 },
      });
      if (r.count !== 1) continue;
      await this.orders.restoreAfterPaidRefund(o, o.items, true);
      await (this.prisma as any).orderStatusLog.create({ data: { orderId: o.id, fromStatus: 2, toStatus: 9, operatorType: 1, note: 'auto-refund-no-start' } });
    }
  }

  @Cron('0 3 * * *')
  async rebuildCapacityCache() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const horizon = new Date(today.getTime() + 30 * 24 * 60 * 60 * 1000);
    const dailies = await (this.prisma as any).shopCapacityDaily.findMany({
      where: { date: { gte: today, lte: horizon } },
    });
    for (const d of dailies) {
      const key = this.redis.capacityKey(d.shopId, d.date.toISOString().slice(0, 10));
      // 与 ensureCapacity 保持同一语义：缓存存"当日剩余量"
      await this.redis.set(key, String(Math.max(0, (d.maxCapacity ?? 999) - d.usedCount)), 60 * 60 * 36);
    }
    this.logger.log(`rebuilt ${dailies.length} capacity entries`);
  }

  @Cron('0 0 * * *')
  async autoCompleteOldOrders() {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const orders = await (this.prisma as any).order.findMany({
      where: { status: { in: [6, 7] }, updatedAt: { lt: cutoff } },
    });
    for (const o of orders) {
      await (this.prisma as any).order.updateMany({
        where: { id: o.id, status: { in: [6, 7] } },
        data: { status: 8, completedAt: new Date() },
      });
    }
  }

  /** 已取消却已付款、自动退失败的单，定时补退 */
  @Cron('*/3 * * * *')
  async retryLatePayRefunds() {
    const orders = await (this.prisma as any).order.findMany({
      where: {
        status: 10,
        payTradeNo: { not: null },
        paidAmount: { gt: 0 },
        statusLogs: { none: { note: 'late-pay-auto-refund' } },
      },
      orderBy: { cancelledAt: 'asc' },
      take: 20,
    });
    for (const o of orders) {
      try {
        await this.payment.refundLatePayment(o, o.payTradeNo);
      } catch (e: any) {
        this.logger.error(`retry late-pay refund order ${o.id}: ${e?.message || e}`);
      }
    }
  }

  /** 支付成功但积分/券/抽奖次数没落完的单，定时补跑 */
  @Cron('*/3 * * * *')
  async retryMemberBenefits() {
    const orders = await (this.prisma as any).order.findMany({
      where: {
        memberSettled: 0,
        status: { in: [2, 3, 4, 5, 6, 7, 8] },
        payTime: { not: null },
      },
      orderBy: { payTime: 'asc' },
      take: 50,
    });
    for (const o of orders) {
      try {
        await this.member.onOrderPaid(o.id);
      } catch (e: any) {
        this.logger.error(`retry member benefits order ${o.id}: ${e?.message || e}`);
      }
    }
  }

  @Cron('*/10 * * * *')
  async autoAgreeRefund24h() {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const refunds = await (this.prisma as any).orderRefund.findMany({
      where: { status: 1, createdAt: { lt: cutoff } },
      include: { order: true },
    });
    for (const r of refunds) {
      // 真调微信退款（固定 out_refund_no 幂等），成功后才落库；单笔失败不影响其他退款单
      try {
        await this.payment.createRefund(r.orderId, r.refundAmount ?? r.order.finalAmount);
      } catch (e: any) {
        this.logger.error(`auto-agree refund ${r.id} failed: ${e?.message || e}`);
        continue;
      }
      // 条件更新：只处理仍处于"申请中"的退款单，防与人工同意并发重复退
      const u = await (this.prisma as any).orderRefund.updateMany({
        where: { id: r.id, status: 1 },
        data: { status: 4, bakerAgreed: 1, refundedAt: new Date() },
      });
      if (u.count !== 1) continue;
      // 条件更新订单：状态范围与人工同意退款（agreeRefund）保持一致，防覆盖已取消/已完成订单
      const o = await (this.prisma as any).order.updateMany({
        where: { id: r.orderId, status: { in: [2, 3, 4, 5, 6, 7] } },
        data: { status: 9 },
      });
      if (o.count !== 1) continue;
      const refundItems = await (this.prisma as any).orderItem.findMany({ where: { orderId: r.orderId }, select: { productId: true, qty: true } });
      const releaseCap = [2, 3].includes(r.order.status);
      await this.orders.restoreAfterPaidRefund(r.order, refundItems, releaseCap);
    }
  }
}