import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { NotificationService } from '../notification/notification.service';
import { QueueService } from '../../common/queue/queue.service';
import { PaymentService } from '../payment/payment.service';

@Injectable()
export class JobService implements OnModuleInit {
  private readonly logger = new Logger('Job');

  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private notif: NotificationService,
    private queue: QueueService,
    private payment: PaymentService,
  ) {}

  onModuleInit() {}

  @Cron('*/2 * * * *')
  async cancelUnpaidOrders() {
    const cutoff = new Date(Date.now() - 15 * 60 * 1000);
    const orders = await (this.prisma as any).order.findMany({
      where: { status: 1, createdAt: { lt: cutoff } },
      include: { items: true },
    });
    for (const o of orders) {
      // 条件更新：只有仍是待付款状态才取消，防与用户手动取消/支付回调并发导致重复回补
      const r = await (this.prisma as any).order.updateMany({
        where: { id: o.id, status: 1 },
        data: { status: 10, cancelledAt: new Date() },
      });
      if (r.count !== 1) continue;
      const totalQty = o.items.reduce((s: number, it: any) => s + it.qty, 0);
      const dateStr = o.pickupDate.toISOString().slice(0, 10);
      const key = this.redis.capacityKey(o.shopId, dateStr);
      const exists = await this.redis.get(key);
      if (exists !== null) await this.redis.raw.incrby(key, totalQty);
      // 回补固定库存（下单时已扣减）
      for (const it of o.items) {
        await (this.prisma as any).product.updateMany({ where: { id: it.productId, stock: { not: null } }, data: { stock: { increment: it.qty } } });
      }
      const daily = await (this.prisma as any).shopCapacityDaily.findUnique({
        where: { shopId_date: { shopId: o.shopId, date: o.pickupDate } },
      });
      if (daily) {
        await (this.prisma as any).shopCapacityDaily.update({
          where: { id: daily.id },
          data: { usedCount: Math.max(0, daily.usedCount - totalQty) },
        });
      }
      await (this.prisma as any).orderStatusLog.create({ data: { orderId: o.id, fromStatus: 1, toStatus: 10, operatorType: 1, note: 'auto-cancel' } });
    }
    if (orders.length) this.logger.log(`auto-cancelled ${orders.length} unpaid orders`);
  }

  @Cron('*/5 * * * *')
  async remindAndRefundTimeout() {
    const remindCutoff = new Date(Date.now() - 30 * 60 * 1000);
    const refundCutoff = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const remind = await (this.prisma as any).order.findMany({ where: { status: 2, payTime: { lt: remindCutoff, gt: refundCutoff } } });
    for (const o of remind) {
      await this.notif.push(o.userId, 1, '订单等待接单', '请耐心等待烘焙师接单', `/orders/${o.id}`);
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
      const totalQty = await (this.prisma as any).orderItem.aggregate({ where: { orderId: o.id }, _sum: { qty: true } });
      const dateStr = o.pickupDate.toISOString().slice(0, 10);
      const key = this.redis.capacityKey(o.shopId, dateStr);
      const exists = await this.redis.get(key);
      if (exists !== null) await this.redis.raw.incrby(key, totalQty._sum.qty || 0);
      // 回补固定库存（下单时已扣减）
      for (const it of o.items) {
        await (this.prisma as any).product.updateMany({ where: { id: it.productId, stock: { not: null } }, data: { stock: { increment: it.qty } } });
      }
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
      where: { status: { in: [6, 7] }, payTime: { lt: cutoff } },
    });
    for (const o of orders) {
      await (this.prisma as any).order.update({ where: { id: o.id }, data: { status: 8, completedAt: new Date() } });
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
      const totalQty = await (this.prisma as any).orderItem.aggregate({ where: { orderId: r.orderId }, _sum: { qty: true } });
      const dateStr = r.order.pickupDate.toISOString().slice(0, 10);
      const key = this.redis.capacityKey(r.order.shopId, dateStr);
      const exists = await this.redis.get(key);
      if (exists !== null) await this.redis.raw.incrby(key, totalQty._sum.qty || 0);
      // 回补固定库存（下单时已扣减）
      const refundItems = await (this.prisma as any).orderItem.findMany({ where: { orderId: r.orderId }, select: { productId: true, qty: true } });
      for (const it of refundItems) {
        await (this.prisma as any).product.updateMany({ where: { id: it.productId, stock: { not: null } }, data: { stock: { increment: it.qty } } });
      }
    }
  }
}