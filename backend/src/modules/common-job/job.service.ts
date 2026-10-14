import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { PaymentService } from '../payment/payment.service';
import { OrderService } from '../order/order.service';
import { StockService } from '../stock/stock.service';
import { MaterialService } from '../material/material.service';
import { MembershipService } from '../membership/membership.service';
import { sendAlert } from '../../common/alert/alert';

@Injectable()
export class JobService implements OnModuleInit {
  private readonly logger = new Logger('Job');

  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private payment: PaymentService,
    private orders: OrderService,
    private stock: StockService,
    private material: MaterialService,
    private membership: MembershipService,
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
      // P0-3：翻转 + 回补 + 日志同事务（旧版分三步、中途失败只回滚状态，已回库的库存退不回去）。
      // 没抢到门闩（用户已手动取消/已支付）则返回 false 静默跳过；真异常下轮任务重走，不需手工补偿。
      try {
        const done = await this.orders.cancelUnpaidAtomically(o, 'timeout-restore', {
          operatorType: 1, note: 'auto-cancel',
        });
        if (done) cancelled += 1;
      } catch (e: any) {
        this.logger.error(`auto-cancel failed order ${o.id}, tx rolled back: ${e?.message || e}`);
      }
    }
    if (cancelled) this.logger.log(`auto-cancelled ${cancelled} unpaid orders`);
    // 超时未付的混合组：按组整组取消（子单回补），见 order.service.autoCancelExpiredGroups
    try {
      const gc = await this.orders.autoCancelExpiredGroups();
      if (gc) this.logger.log(`auto-cancelled ${gc} unpaid order groups`);
    } catch (e: any) {
      this.logger.error(`auto-cancel groups failed: ${e?.message || e}`);
    }
    // 兜底：组已取消(10)却残留待付子单。必须走正式取消，才会退库存、退券。
    // 直接 updateMany 只改状态，创建时扣掉的库存永远补不回来。
    try {
      const orphans = await this.prisma.order.findMany({
        where: { status: 1, groupId: { not: null }, orderGroup: { status: 10 } },
      });
      let mopped = 0;
      for (const o of orphans) {
        try {
          const done = await this.orders.cancelUnpaidAtomically(o, 'cancel-restore', {
            operatorType: 1, note: 'orphan-group-sub',
          });
          if (done) mopped += 1;
        } catch (e: any) {
          this.logger.error(`mop orphan group sub ${o.id} failed, tx rolled back: ${e?.message || e}`);
        }
      }
      if (mopped) this.logger.log(`mopped ${mopped} orphan group sub-orders`);
    } catch (e: any) {
      this.logger.error(`mop orphan group subs failed: ${e?.message || e}`);
    }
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

  /**
   * 每日对账（P1）：给“最终一致性”补眼睛——扫钱/货/料账漂移并告警店主（type 4 系统通知）。
   * 规则刻意保守防误报：短时漂移（队列重试 / retryMaterialDeduct 3 分钟补跑窗口内）不报，只报持续异常。
   * 未做「库存流水累计 vs 现值」核对：商品建品时的初始库存无流水基线，硬核对会误报，留待盘点流程覆盖。
   * 本任务只读 + 至多一条通知，可重入，无需互斥锁；修复后漂移消失即自然停止提醒。
   */
  @Cron('0 4 * * *', { timeZone: 'Asia/Shanghai' })
  async reconcileDaily() {
    const alerts: { kind: string; refId: number; detail: string }[] = [];
    try {
      const keeper = await this.prisma.user.findFirst({ where: { role: 2 }, select: { id: true } });
      if (!keeper) return { alerts }; // 无店主账号（理论不可能）：跳过告警

      // ① 料账漂移：已付/完成单超过 2h 仍 materialSettled=0。
      //    正常链路 = 同步扣料 / 队列扣料(5 次重试) / 3 分钟补跑，任一成功都会置 1；持续为 0 才是真异常。
      const staleBefore = new Date(Date.now() - 2 * 3600 * 1000);
      const unsettled = await this.prisma.order.findMany({
        where: { status: { in: [2, 8] }, materialSettled: 0, payTime: { lt: staleBefore }, deletedAt: null },
        select: { id: true, orderNo: true, payTime: true },
      });
      for (const o of unsettled) {
        alerts.push({ kind: 'material-drift', refId: o.id, detail: `订单 ${o.orderNo} 已付款超 2 小时仍未扣耗材（materialSettled=0），队列与定时补跑均未成功，需人工核对` });
      }

      // ② 支付流水缺失：已用微信支付付清，但 paymentTransaction 没有这笔 tradeNo。
      //    旧回调先改订单状态再另开事务写流水，第二步失败后微信重投会短路成功，对账原先看不见。
      //    组合单的流水挂在第一张子单上，所以子单不逐张查，只查组自己的 payTradeNo。
      const paidSingles = await this.prisma.order.findMany({
        where: {
          status: { in: [2, 8] },
          payMethod: 1,
          groupId: null,
          payTradeNo: { not: null },
          payTime: { lt: staleBefore },
          deletedAt: null,
        },
        select: { id: true, orderNo: true, payTradeNo: true },
      });
      for (const o of paidSingles) {
        const tx = await this.prisma.paymentTransaction.findUnique({ where: { tradeNo: o.payTradeNo! } });
        if (!tx) {
          alerts.push({ kind: 'ledger-missing', refId: o.id, detail: `订单 ${o.orderNo} 已微信支付，但对账流水缺失（tradeNo=${o.payTradeNo}）` });
        }
      }
      const paidGroups = await this.prisma.orderGroup.findMany({
        where: { status: 2, payMethod: 1, payTradeNo: { not: null }, payTime: { lt: staleBefore } },
        select: { id: true, groupNo: true, payTradeNo: true },
      });
      for (const g of paidGroups) {
        const tx = await this.prisma.paymentTransaction.findUnique({ where: { tradeNo: g.payTradeNo! } });
        if (!tx) {
          alerts.push({ kind: 'ledger-missing', refId: g.id, detail: `组合单 ${g.groupNo} 已微信支付，但对账流水缺失（tradeNo=${g.payTradeNo}）` });
        }
      }

      // ③ 组账漂移：组已付款但存在待付子单（整组激活不完整 / 清尾兜底漏网）
      // 全量扫（凌晨低峰；对账宁可慢不可截断漏报），已付组通常不过百，逐组 count 成本可忽略
      const groups = await this.prisma.orderGroup.findMany({ where: { status: 2 }, select: { id: true, groupNo: true } });
      for (const g of groups) {
        const pending = await this.prisma.order.count({ where: { groupId: g.id, status: 1, deletedAt: null } });
        if (pending > 0) {
          alerts.push({ kind: 'group-drift', refId: g.id, detail: `支付组 ${g.groupNo} 已付款但仍有 ${pending} 张子单待付款（激活不完整），需人工核对` });
        }
      }

      // 汇总一条告警给店主（type 4=系统；relatedId 空=汇总条，单条明细在 content 里）
      if (alerts.length) {
        const preview = alerts.slice(0, 10).map((a) => a.detail).join('；');
        const extra = alerts.length > 10 ? `；另有 ${alerts.length - 10} 条漂移` : '';
        await this.prisma.notification.create({
          data: {
            userId: keeper.id,
            type: 4,
            title: '对账提醒',
            content: `发现 ${alerts.length} 条账目漂移：${(preview + extra).slice(0, 500)}`,
            link: '/',
          },
        });
        this.logger.warn(`reconcile: ${alerts.length} drift(s): ${(preview + extra).slice(0, 300)}`);
        // P1-5：对账漂移同步推一条外部 webhook（站内信要店主主动打开后台才看得见）
        void sendAlert('对账提醒', `发现 ${alerts.length} 条账目漂移：${(preview + extra).slice(0, 500)}`).catch(() => {});
      }
    } catch (e: any) {
      this.logger.error(`reconcile failed: ${e?.message || e}`);
    }
    return { alerts };
  }

  @Cron('10 0 * * *', { timeZone: 'Asia/Shanghai' })
  async issueBirthdayCoupons() {
    const attempt = `job:birthday-coupons:${new Date().toISOString().slice(0, 10)}`;
    const got = await this.redis.raw.set(attempt, '1', 'EX', 900, 'NX');
    if (!got) return;
    try {
      const n = await this.membership.issueBirthdayCoupons();
      if (n) this.logger.log(`birthday coupons: ${n}`);
    } catch (e: any) {
      this.logger.error(`birthday coupons failed: ${e?.message || e}`);
    }
  }

  @Cron('20 0 * * *', { timeZone: 'Asia/Shanghai' })
  async expireStalePoints() {
    try {
      const n = await this.membership.expireStalePoints();
      if (n) this.logger.log(`expired points users: ${n}`);
    } catch (e: any) {
      this.logger.error(`expire points failed: ${e?.message || e}`);
    }
  }

  @Cron('*/5 * * * *')
  async retryMemberSettle() {
    const orders = await this.prisma.order.findMany({
      where: { status: { in: [2, 8] }, memberSettled: 0, deletedAt: null },
      select: { id: true },
      take: 50,
    });
    for (const o of orders) {
      try { await this.membership.onOrderPaid(o.id); } catch (e: any) {
        this.logger.error(`retry member settle ${o.id}: ${e?.message || e}`);
      }
    }
  }

}
