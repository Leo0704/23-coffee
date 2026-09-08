import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { NotificationService } from '../notification/notification.service';
import { QueueService } from '../../common/queue/queue.service';
import { PaymentService } from '../payment/payment.service';
import { MemberService } from '../member/member.service';
import { OrderService } from '../order/order.service';
import { StockService } from '../stock/stock.service';
import { MaterialService } from '../material/material.service';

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
    private stock: StockService,
    private material: MaterialService,
  ) {}

  onModuleInit() {}

  /** 每 5 分钟：已过开门时间则把记库存补回定额（每店每天一次） */
  @Cron('*/5 * * * *', { timeZone: 'Asia/Shanghai' })
  async resetDailyStock() {
    try {
      await this.stock.resetAtOpen();
    } catch (e: any) {
      this.logger.error(`daily stock reset failed: ${e?.message || e}`);
    }
  }

  /** 每 5 分钟：已过打烊则把当天现做单标成已完成 */
  @Cron('*/5 * * * *', { timeZone: 'Asia/Shanghai' })
  async completeMadeNowAtClose() {
    try {
      const n = await this.orders.completeMadeNowAtClose();
      if (n) this.logger.log(`auto-completed ${n} made-now orders at close`);
    } catch (e: any) {
      this.logger.error(`auto-complete at close failed: ${e?.message || e}`);
    }
  }

  /** 每天北京时间 0:05：给「3 天后过生日」的会员发全场 88 折券。
   *  NX 互斥锁防多实例/重叠双发；0:35 补跑一次兜中途失败（member 侧按「年内已发过」幂等，重跑安全）。 */
  @Cron('5 0 * * *', { timeZone: 'Asia/Shanghai' })
  async issueBirthdayCoupons() {
    await this.runBirthdayCoupons('0:05');
  }

  @Cron('35 0 * * *', { timeZone: 'Asia/Shanghai' })
  async issueBirthdayCouponsRetry() {
    await this.runBirthdayCoupons('0:35');
  }

  private async runBirthdayCoupons(attempt: string) {
    const got = await this.redis.raw.set('job:birthday-coupons', attempt, 'EX', 900, 'NX');
    if (!got) {
      this.logger.log(`birthday coupons: skip ${attempt}, lock held`);
      return;
    }
    try {
      const n = await this.member.issueBirthdayCoupons();
      if (n) this.logger.log(`birthday coupons: ${n}`);
    } catch (e: any) {
      // 锁 15 分钟自动释放，下一次补跑/次日 0:05 幂等重发（member 侧年内去重）
      this.logger.error(`birthday coupons failed (${attempt}): ${e?.message || e}`);
    }
  }

  /** 每天北京时间 1:10：积分满 12 个月 FIFO 过期 */
  @Cron('10 1 * * *', { timeZone: 'Asia/Shanghai' })
  async expireStalePoints() {
    // 互斥锁（NX+TTL 自释放）：防多实例/重叠执行；任务幂等，漏跑下轮补齐
    if (!(await this.redis.raw.set('job:expire-points', '1', 'EX', 300, 'NX'))) return;
    try {
      const n = await this.member.expireStalePoints();
      if (n) this.logger.log(`points expired: ${n}`);
    } catch (e: any) {
      this.logger.error(`points expire failed: ${e?.message || e}`);
    }
  }

  @Cron('*/2 * * * *')
  async cancelUnpaidOrders() {
    // 互斥锁（NX+TTL 自释放）：防多实例/重叠执行；任务幂等，漏跑下轮补齐
    if (!(await this.redis.raw.set('job:cancel-unpaid', '1', 'EX', 190, 'NX'))) return;
    const cutoff = new Date(Date.now() - 15 * 60 * 1000);
    // 只取消单订单；混合组子单不在这里逐个取消——组子单的微信支付单挂在组号上，
    // 逐单 closeorder 必然失败导致闸门失效，会与组支付回调竞态（收全款少发货）。
    // 组超时统一走下方 autoCancelExpiredGroups 按组整组取消。
    const orders = await (this.prisma as any).order.findMany({
      where: { status: 1, groupId: null, createdAt: { lt: cutoff } },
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
    // 超时未付的混合组：按组整组取消（子单回补 + 退券），见 order.service.autoCancelExpiredGroups
    try {
      const gc = await this.orders.autoCancelExpiredGroups();
      if (gc) this.logger.log(`auto-cancelled ${gc} unpaid order groups`);
    } catch (e: any) {
      this.logger.error(`auto-cancel groups failed: ${e?.message || e}`);
    }
    // 兜底：组已取消(10)却残留待付子单（cancelGroup 中途失败等）→ 清尾置取消，不留孤儿单
    try {
      const orphan = await (this.prisma as any).order.updateMany({
        where: { status: 1, groupId: { not: null }, orderGroup: { status: 10 } },
        data: { status: 10, cancelledAt: new Date() },
      });
      if (orphan.count) this.logger.log(`mopped ${orphan.count} orphan group sub-orders`);
    } catch (e: any) {
      this.logger.error(`mop orphan group subs failed: ${e?.message || e}`);
    }
  }

  @Cron('0 3 * * *')
  async rebuildCapacityCache() {
    // 互斥锁（NX+TTL 自释放）：防多实例/重叠执行；任务幂等，漏跑下轮补齐
    if (!(await this.redis.raw.set('job:rebuild-capacity', '1', 'EX', 300, 'NX'))) return;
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

  /** 已取消却已付款、自动退失败的单，定时补退 */
  @Cron('*/3 * * * *')
  async retryLatePayRefunds() {
    // 互斥锁（NX+TTL 自释放）：防多实例/重叠执行；任务幂等，漏跑下轮补齐
    if (!(await this.redis.raw.set('job:retry-latepay-refund', '1', 'EX', 260, 'NX'))) return;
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

    // 组单补退：已取消(10)但已收款、且子单尚无组退款标记的组。
    const groups = await (this.prisma as any).orderGroup.findMany({
      where: {
        status: 10,
        payTradeNo: { not: null },
        paidAmount: { gt: 0 },
        orders: { some: { statusLogs: { none: { note: 'group-late-pay-auto-refund' } } } },
      },
      take: 20,
    });
    for (const g of groups) {
      try {
        await this.payment.refundLateGroupPayment(g, g.payTradeNo);
      } catch (e: any) {
        const errMsg = e?.message || e;
        // 证书未配置属环境缺失：全天重试会刷屏，降级为 ERROR 但仅当场打一次；其余错误照常
        this.logger.error(`retry late-pay group refund ${g.groupNo}: ${typeof errMsg === 'string' ? errMsg.slice(0, 120) : JSON.stringify(errMsg)}`);
      }
    }
  }

  /** 退款已到账但会员权益回滚没跑完的单（refundSettled=1），定时补跑 */
  @Cron('*/3 * * * *')
  async retryRefundSettles() {
    // 互斥锁（NX+TTL 自释放）：防多实例/重叠执行；任务幂等，漏跑下轮补齐
    if (!(await this.redis.raw.set('job:retry-refund-settle', '1', 'EX', 260, 'NX'))) return;
    const orders = await (this.prisma as any).order.findMany({
      where: { refundSettled: 1 },
      take: 20,
    });
    for (const o of orders) {
      try {
        await this.member.onOrderRefunded(o.id, o.refundSettledAmount || o.finalAmount || 0);
        await (this.prisma as any).order.updateMany({
          where: { id: o.id, refundSettled: 1 },
          data: { refundSettled: 2 },
        });
      } catch (e: any) {
        this.logger.error(`retry refund-settle order ${o.id}: ${e?.message || e}`);
      }
    }
  }

  /** 支付成功但积分/券/抽奖次数没落完的单，定时补跑 */
  /** 支付成功但耗材没扣完的单，定时补跑（幂等：materialSettled 抢占防重扣） */
  @Cron('*/3 * * * *')
  async retryMaterialDeduct() {
    // 互斥锁（NX+TTL 自释放）：防多实例/重叠执行；任务幂等，漏跑下轮补齐
    if (!(await this.redis.raw.set('job:retry-material', '1', 'EX', 260, 'NX'))) return;
    const orders = await (this.prisma as any).order.findMany({
      where: {
        materialSettled: 0,
        status: { in: [2, 8] },
        payTime: { not: null },
      },
      orderBy: { payTime: 'asc' },
      take: 50,
    });
    for (const o of orders) {
      try {
        await this.material.deductForOrder(o.id);
      } catch (e: any) {
        this.logger.error(`retry material deduct order ${o.id}: ${e?.message || e}`);
      }
    }
  }

  @Cron('*/3 * * * *')
  async retryMemberBenefits() {
    // 互斥锁（NX+TTL 自释放）：防多实例/重叠执行；任务幂等，漏跑下轮补齐
    if (!(await this.redis.raw.set('job:retry-member', '1', 'EX', 260, 'NX'))) return;
    const orders = await (this.prisma as any).order.findMany({
      where: {
        memberSettled: 0,
        status: { in: [2, 8] },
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

}
