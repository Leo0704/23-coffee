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
    const orders = await this.prisma.order.findMany({
      where: {
        status: 1,
        groupId: null,
        createdAt: { lt: cutoff },
        // 收银台挂单（先打印后收款）豁免：无 15 分钟超时取消，等店主确认收款
        statusLogs: { none: { note: 'admin-cash-hold' } },
      },
      include: { items: true },
    });
    let cancelled = 0;
    for (const o of orders) {
      if (!(await this.orders.canCancelUnpaid(o))) continue;
      // 条件更新：只有仍是待付款状态才取消，防与用户手动取消/支付回调并发导致重复回补
      const r = await this.prisma.order.updateMany({
        where: { id: o.id, status: 1 },
        data: { status: 10, cancelledAt: new Date() },
      });
      if (r.count !== 1) continue;
      try {
        await this.orders.releaseUnpaidSideEffects(o, o.items, 'timeout-restore');
      } catch (e: any) {
        // 回补失败：恢复为待付款（下轮任务重试全流程），避免“已置取消但库存/产能/券永久丢失”
        await this.prisma.order.updateMany({
          where: { id: o.id, status: 10 },
          data: { status: 1, cancelledAt: null },
        });
        this.logger.error(`auto-cancel restore-failed order ${o.id}, rolled back to pending: ${e?.message || e}`);
        continue;
      }
      await this.prisma.orderStatusLog.create({ data: { orderId: o.id, fromStatus: 1, toStatus: 10, operatorType: 1, note: 'auto-cancel' } });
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
      const orphan = await this.prisma.order.updateMany({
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
    const dailies = await this.prisma.shopCapacityDaily.findMany({
      where: { date: { gte: today, lte: horizon } },
    });
    for (const d of dailies) {
      const key = this.redis.capacityKey(d.shopId, d.date.toISOString().slice(0, 10));
      // 与 ensureCapacity 保持同一语义：缓存存"当日剩余量"
      await this.redis.set(key, String(Math.max(0, (d.maxCapacity ?? 999) - d.usedCount)), 60 * 60 * 36);
    }
    this.logger.log(`rebuilt ${dailies.length} capacity entries`);
  }

  /** 已取消却已收款的单/组：线上不做退款通道（纯人工退）。支付回调时已同步落账并提醒店主；
   *  本任务兜底：每 5 分钟再捞“已收款、未登记、未提醒”的单/组打提醒，防止漏网款项悬着无人退。 */
  @Cron('*/5 * * * *')
  async remindManualRefunds() {
    // 互斥锁（NX+TTL 自释放）：防多实例/重叠执行；任务幂等，漏跑下轮补齐
    if (!(await this.redis.raw.set('job:remind-manual-refund', '1', 'EX', 260, 'NX'))) return;
    const orders = await this.prisma.order.findMany({
      where: {
        status: 10,
        payTradeNo: { not: null },
        paidAmount: { gt: 0 },
        refundSettled: { not: 2 },
        statusLogs: { none: { note: 'manual-refund-remind' } },
      },
      orderBy: { cancelledAt: 'asc' },
      take: 20,
    });
    for (const o of orders) {
      try {
        await this.payment.journalManualRefundable(o, o.payTradeNo, o.paidAmount, '待人工退款（定时兜底提醒）');
      } catch (e: any) {
        this.logger.error(`remind manual-refund order ${o.id}: ${e?.message || e}`);
      }
    }
    const groups = await this.prisma.orderGroup.findMany({
      where: { status: 10, payTradeNo: { not: null }, paidAmount: { gt: 0 } },
      take: 20,
    });
    for (const g of groups) {
      try {
        await this.payment.journalManualRefundableGroup(this.prisma, g, g.payTradeNo, '待人工退款（定时兜底提醒）');
      } catch (e: any) {
        const msg: string = e?.message || '';
        this.logger.error(`remind manual-refund group ${g.groupNo}: ${String(msg).slice(0, 120)}`);
      }
    }
  }

  /** 退款已到账但会员权益回滚没跑完的单（refundSettled=1），定时补跑 */
  @Cron('*/3 * * * *')
  async retryRefundSettles() {
    // 互斥锁（NX+TTL 自释放）：防多实例/重叠执行；任务幂等，漏跑下轮补齐
    if (!(await this.redis.raw.set('job:retry-refund-settle', '1', 'EX', 260, 'NX'))) return;
    const orders = await this.prisma.order.findMany({
      where: { refundSettled: 1 },
      take: 20,
    });
    for (const o of orders) {
      try {
        await this.member.onOrderRefunded(o.id, o.refundSettledAmount || o.finalAmount || 0);
        await this.prisma.order.updateMany({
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
    const orders = await this.prisma.order.findMany({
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
    const orders = await this.prisma.order.findMany({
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
