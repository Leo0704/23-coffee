// admin 统计/台账域：工作台 dashboard、营收统计、到账流水、热销/滞销。
// 从 admin.service.ts 拆出（P2 重构：只搬家不改逻辑）。这些全是「算钱的账」，口径必须一致。
// 小店不做退款功能：退款相关接口/统计已删除（异常到账只落流水并提醒店主人工核对）。

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { serveText, SERVE } from '../../common/utils/serve';
import { beijingMonthRange, beijingStartOfDay, beijingYmd, beijingYmdOfUtc, hhmmOfUtcTime } from '../../common/utils/beijing-time';
import { decryptPhone } from './admin.helpers';

/** 工作台待办的商品行文案：名称 + 规格/冰热/豆子 + 备注，备注里已有的不重复。 */
export function formatOrderItemLabel(it: any): string {
  const name = it?.productSnapshot?.name || '';
  if (!name) return '';
  const remark = it?.customOptions?.message ? String(it.customOptions.message) : '';
  const bits: string[] = [];
  if (it?.specName) bits.push(String(it.specName));
  if (Number(it?.temp) === 1) bits.push('热');
  else if (Number(it?.temp) === 2) bits.push('冰');
  if (it?.beanName) bits.push(String(it.beanName));
  const extras = bits.filter((b) => !remark.includes(b));
  const optText = extras.length ? `（${extras.join(' / ')}）` : '';
  return `${name}${optText}${remark ? ` ${remark}` : ''}`;
}

@Injectable()
export class AdminStatsService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
  ) {}

  async login(username: string, password: string, ip = '') {
    const adminUser = process.env.ADMIN_USER || 'admin';
    // 系统未上线、无存量账号：只认 scrypt 哈希（ADMIN_PASS_HASH），不接受也不兼容明文
    const passHash = process.env.ADMIN_PASS_HASH || '';
    if (!passHash) {
      // 未配置哈希直接拒登，不给任何默认密码，并给出可执行指引
      throw new BizError(ErrorCode.VALIDATION_ERROR, '后台密码哈希未配置：请在 .env 设置 ADMIN_PASS_HASH（cd backend && node scripts/gen-admin-hash.js \'你的密码\'）');
    }

    const { verifyScryptHash, MAX_FAILS, LOCK_SECONDS } = require('./admin.helpers');
    // 登录限流双维度：来源 IP + 账号全局。只按 IP 计数可被换 IP（代理池）绕过——
    // 每 IP 重新拿到 5 次机会；账号维度才兜得住分布式爆破。两键都拒绝错密码；
    // 密码正确仍放行并清零（真店主不因别人试探被锁死——锁窗内也要验一次密才能区分店主与攻击者，
    // 单 IP 的尝试量另由全局限流中间件兜底）。
    const ipFailKey = `admin:fail:${ip}:${username}`;
    const acctFailKey = `admin:fail:account:${username}`;
    const [ipFails, acctFails] = await Promise.all([this.redis.get(ipFailKey), this.redis.get(acctFailKey)]);
    const accountLocked = Number(acctFails || 0) >= MAX_FAILS;
    const ipLocked = Number(ipFails || 0) >= MAX_FAILS;
    // 恒定运行验密：用户名不对也不短路（消时序差）；先验密才能执行「锁窗内正确密码放行」
    const hashOk = verifyScryptHash(password, passHash);
    const passOk = hashOk && username === adminUser;
    if (!passOk) {
      // 已锁定时不再累计（计数在锁窗内冻结，15 分钟无新失败自动衰减，误刷不会永久锁人）
      if (accountLocked || ipLocked) {
        throw new BizError(ErrorCode.VALIDATION_ERROR, '尝试次数过多，请 15 分钟后再试');
      }
      // 以本次 incr 的返回值判定是否进入锁窗，而不是用上面读到的快照——
      // 并发分布式尝试时快照会过期、冲破阈值；返回值是原子的，窗口外最后一个也能被拦在门外
      const [ipCount, acctCount] = await Promise.all([
        this.redis.incr(ipFailKey),
        this.redis.incr(acctFailKey),
      ]);
      await Promise.all([
        this.redis.raw.expire(ipFailKey, LOCK_SECONDS),
        this.redis.raw.expire(acctFailKey, LOCK_SECONDS),
      ]);
      if (ipCount >= MAX_FAILS || acctCount >= MAX_FAILS) {
        throw new BizError(ErrorCode.VALIDATION_ERROR, '尝试次数过多，请 15 分钟后再试');
      }
      throw new BizError(ErrorCode.JWT_INVALID);
    }
    await Promise.all([this.redis.del(ipFailKey), this.redis.del(acctFailKey)]);
    const shop = await this.prisma.shop.findFirst();
    const uid = shop?.bakerId || 1;

    const { signToken } = require('../../common/utils/jwt');
    const token = signToken({ uid, openid: 'admin', role: 2, scope: 'admin' });
    // 管理后台会话单独存放（session:admin:），与店主的小程序会话互不影响，不会互相顶下线
    await this.redis.set(`session:admin:${uid}`, token, 60 * 60 * 24 * 30);
    return { token, userInfo: { username, role: 2 } };
  }

  async dashboard() {
    // 工作台：已付款未完成（status=2）全部列出，含明天及以后的预约单。
    // 今日订单/实收仍按 pickupDate=今天（昨晚付、今早取的算今天）。
    // pickupDate 是 @db.Date，用 Date.UTC 的北京日历日 0 点存/查。
    const ymd = beijingYmd();
    const todayStr = `${ymd.year}-${String(ymd.month).padStart(2, '0')}-${String(ymd.day).padStart(2, '0')}`;
    const notDeleted: { deletedAt: null } = { deletedAt: null };
    const doingWhere = { ...notDeleted, status: 2 };
    const [doingAgg, doingList, overview] = await Promise.all([
      this.prisma.order.aggregate({ where: doingWhere, _count: true, _sum: { finalAmount: true } }),
      this.prisma.order.findMany({
        where: doingWhere,
        orderBy: [{ pickupDate: 'asc' }, { pickupTimeStart: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
        take: 50,
        select: {
          id: true, orderNo: true, status: true, deliveryType: true, serveType: true, payMethod: true, pickupCode: true,
          finalAmount: true, notes: true, pickupDate: true, pickupTimeStart: true, pickupTimeEnd: true, items: true,
        },
      }),
      this.statsOverview(),
    ]);
    // 时间格式化：MySQL TIME 列被 Prisma 读成 1970 基准 Date，其 UTC 时刻即营业时刻
    const fmt = (v: any) => { const m = String(v instanceof Date ? v.toISOString() : (v ?? '')).match(/(\d{2}):(\d{2})/); return m ? `${m[1]}:${m[2]}` : ''; };
    const dateStr = (v: any) => {
      if (!v) return '';
      if (v instanceof Date) return v.toISOString().slice(0, 10);
      return String(v).slice(0, 10);
    };
    const nextOf = (s: number): { label: string; to: number }[] => {
      if (s === 2) return [{ label: '标记完成', to: 8 }];
      return [];
    };
    const list = doingList.map((o: any) => {
      const qty = (o.items || []).reduce((s: number, it: any) => s + (it.qty || 0), 0);
      // 做单的人要一眼看全：至少列前三样，别只给第一样 +「等 N 件」。
      // 冰热/豆子/规格也要带上：工作台是出品口，只看到“美式”没法做。
      const labels = (o.items || []).map((it: any) => formatOrderItemLabel(it)).filter(Boolean);
      const shown = labels.slice(0, 3).join('、');
      const more = labels.length > 3 || qty > labels.length;
      const serveType = Number(o.serveType);
      const pickupDate = dateStr(o.pickupDate);
      return {
        id: o.id,
        orderNo: o.orderNo,
        status: o.status,
        deliveryType: o.deliveryType,
        serveType,
        _serveText: serveType === SERVE.DINE && o.tableNo ? `${serveText(serveType)} ${o.tableNo} 号桌` : serveText(serveType),
        tableNo: o.tableNo || null,
        payMethod: o.payMethod,
        pickupCode: o.pickupCode,
        finalAmount: o.finalAmount,
        notes: o.notes,
        _pickupDate: pickupDate,
        _isToday: pickupDate === todayStr,
        _isOverdue: Boolean(pickupDate && pickupDate < todayStr),
        _pickupStart: fmt(o.pickupTimeStart),
        _pickupEnd: fmt(o.pickupTimeEnd),
        _qty: qty,
        _itemsText: labels.length ? `${shown}${more ? ` 等${qty}件` : ''}` : (qty ? `共${qty}件` : ''),
        _deliveryText: serveType === SERVE.DELIVERY ? '配送' : '自提',
        _isCash: o.payMethod === 9,
        _nextActions: nextOf(o.status),
      };
    });
    return {
      paidCount: doingAgg._count,
      paidAmount: doingAgg._sum.finalAmount || 0,
      todayList: list,
      ...overview,
    };
  }

  /** 一笔订单项算不算「预约」：只看日期——下单日（北京）< 取货日即预约，同一天进店单不算。
   *  预约不再是商品属性（商品级 preorder 已下线），任何商品未来取货都进预约统计/角标。 */
  private isPreorderItem(it: any, pickupDateStr: string): boolean {
    if (!pickupDateStr) return false;
    if (it?.createdAtOfOrder) return beijingYmdOfUtc(it.createdAtOfOrder) < pickupDateStr;
    return true; // 无创建时间（旧夹具）按预约算，别漏提醒
  }

  async unfinishedPreorders() {
    // 已付款未完成的单里，按日期挑出「下单日 < 取货日」的预约单提醒店主（商品不再分预约类，口径统一看日期）
    // 先过滤再分页：以前先 take:50 再内存筛，忙时预约单会落在窗口外漏提醒。status=2 待办量本身有限（工作台同口径全量聚合），
    // 这里全量取最小字段过滤，返回列表再截 50；count 保持过滤后总数（角标语义不变）。
    const list = await this.prisma.order.findMany({
      where: { status: 2, deletedAt: null },
      select: {
        id: true, orderNo: true, pickupDate: true, createdAt: true,
        items: { select: { productId: true } },
      },
      orderBy: { payTime: 'asc' },
    });
    const preorderList = (list as any[]).filter((o) => {
      const pickupDateStr = o.pickupDate ? new Date(o.pickupDate).toISOString().slice(0, 10) : '';
      return (o.items || []).some((it: any) => this.isPreorderItem({ ...it, createdAtOfOrder: o.createdAt }, pickupDateStr));
    });
    return {
      count: preorderList.length,
      list: preorderList.slice(0, 50).map((o: any) => ({ id: o.id, orderNo: o.orderNo })),
    };
  }

  /** 重复/异常到账（payment_transactions 里没有被订单或组的 payTradeNo 认领的微信单）。
   *  正常微信单已通过订单 paidAmount 计入营收；只有“同一单被多收”的那笔需要额外补进来。 */
  private async extraPaymentsBetween(from: Date, to: Date) {
    const [orders, groups, txs] = await Promise.all([
      this.prisma.order.findMany({
        where: { payTime: { gte: from, lt: to }, payTradeNo: { not: null } },
        select: { payTradeNo: true },
      }),
      this.prisma.orderGroup.findMany({
        where: { payTime: { gte: from, lt: to }, payTradeNo: { not: null } },
        select: { payTradeNo: true },
      }),
      this.prisma.paymentTransaction.findMany({
        where: {
          type: 1, status: 2,
          tradeNo: { not: { startsWith: 'BAL' } },
          finishedAt: { gte: from, lt: to },
        },
        orderBy: { finishedAt: 'desc' },
        take: 300,
        select: { id: true, orderId: true, amount: true, tradeNo: true, finishedAt: true },
      }),
    ]);
    const known = new Set<string>();
    for (const o of orders as any[]) if (o.payTradeNo) known.add(o.payTradeNo);
    for (const g of groups as any[]) if (g.payTradeNo) known.add(g.payTradeNo);
    return (txs as any[]).filter((t) => t.tradeNo && !known.has(t.tradeNo));
  }

  /** 预约统计（按取餐日）：只返回这一天真正产生的预约单 + 有预约量的商品汇总，不列预约量为 0 的商品。 */
  async preorderSummary(dateRaw?: string) {
    const ymd = beijingYmd();
    const today = `${ymd.year}-${String(ymd.month).padStart(2, '0')}-${String(ymd.day).padStart(2, '0')}`;
    const dateStr = String(dateRaw || today).trim();
    const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) throw new BizError(ErrorCode.VALIDATION_ERROR, '日期格式应为 YYYY-MM-DD');
    const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    // 只看这一天已产生的预约单（下单日 < 取货日）；没有任何预约时商品汇总返回空，不把全店商品列上去
    const orders = await this.prisma.order.findMany({
      // 未付款/已付款/已完成都算“已预约”；已取消(10)不算。当天进店单不算预约（见 isPreorderItem）
      where: { pickupDate: date, status: { in: [1, 2, 8] }, deletedAt: null },
      select: {
        id: true, orderNo: true, status: true, createdAt: true, pickupTimeStart: true, pickupTimeEnd: true,
        user: { select: { nickname: true, phoneTail: true } },
        items: {
          select: {
            productId: true, qty: true, specName: true,
            product: { select: { name: true } },
          },
        },
      },
      orderBy: [{ pickupTimeStart: 'asc' }, { createdAt: 'asc' }],
    });
    const byProduct = new Map<number, number>();
    for (const o of orders as any[]) {
      for (const it of o.items || []) {
        if (!this.isPreorderItem({ ...it, createdAtOfOrder: o.createdAt }, dateStr)) continue;
        byProduct.set(it.productId, (byProduct.get(it.productId) || 0) + (Number(it.qty) || 0));
      }
    }
    const products = await this.prisma.product.findMany({
      where: { id: { in: [...byProduct.keys()] } },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: {
        id: true, name: true, categoryId: true, stock: true, dailyQuota: true, isActive: true,
        categoryRel: { select: { name: true, parentId: true, weekday: true } },
      },
    });
    const prodNameById = new Map((products as any[]).map((p: any) => [p.id, p.name]));
    const preorderOrders = (orders as any[])
      .map((o: any) => ({
        id: o.id,
        orderNo: o.orderNo || '',
        status: o.status,
        pickupTimeStart: hhmmOfUtcTime(o.pickupTimeStart),
        pickupTimeEnd: hhmmOfUtcTime(o.pickupTimeEnd),
        customer: o.user?.nickname || '',
        phoneTail: o.user?.phoneTail || '',
        items: (o.items || [])
          .filter((it: any) => this.isPreorderItem({ ...it, createdAtOfOrder: o.createdAt }, dateStr))
          .map((it: any) => ({
            productId: it.productId,
            name: it.product?.name || prodNameById.get(it.productId) || `商品#${it.productId}`,
            qty: Number(it.qty) || 0,
            specName: it.specName || '',
          })),
      }))
      .filter((o: any) => o.items.length > 0);
    return {
      date: dateStr,
      orderCount: preorderOrders.length,
      totalQty: [...byProduct.values()].reduce((s, n) => s + n, 0),
      orders: preorderOrders,
      products: (products as any[])
        .filter((p: any) => (byProduct.get(p.id) || 0) > 0)
        .map((p) => ({
          id: p.id,
          name: p.name,
          categoryName: p.categoryRel?.name || '',
          weekday: p.categoryRel?.weekday ?? null,
          stock: p.stock,
          dailyQuota: p.dailyQuota,
          isActive: p.isActive,
          preorderQty: byProduct.get(p.id) || 0,
        })),
    };
  }

  async statsOverview() {
    // 统计 = 算钱的账。口径：只算今天真正流进店里的钱：
    //   订单外部收款（微信/线下现金等）+ 充值到账（在线微信充值 + 后台充值收款，balance_log type=1）
    // 小店不做退款功能：收入不再扣减退款，也不提供退款统计。
    // 时间边界按“钱哪天到账算哪天”，用北京时间，不依赖服务器时区。
    const todayStart = beijingStartOfDay();
    const { from: monthFrom, to: monthTo } = beijingMonthRange();
    // status 10（取消/撤销）也要算：撤单后才到账的微信付款同样是真流入店的钱。
    const revenueStatuses = { in: [2, 8, 10] };
    // 排除非真到账：0元单 paidAmount=0 也不是到账；余额单（payMethod=2）的钱已在充值日计入，
    // 再算一次会把顾客充 100 花 100 记成 200 收入。
    const orderPaidWhere = (from: Date, to?: Date) => ({
      payTime: { gte: from, ...(to ? { lt: to } : {}) },
      status: revenueStatuses,
      payMethod: { notIn: [0, 2] },
    });
    const todayEnd = new Date(todayStart.getTime() + 86400000);
    const [daily, monthly, dailyRecharge, monthlyRecharge, totalUsers, extraDaily, extraMonthly] =
      await Promise.all([
        this.prisma.order.aggregate({ where: orderPaidWhere(todayStart) as any, _sum: { paidAmount: true }, _count: true }),
        this.prisma.order.aggregate({ where: orderPaidWhere(monthFrom, monthTo) as any, _sum: { paidAmount: true }, _count: true }),
        this.prisma.balanceLog.aggregate({ where: { type: 1, createdAt: { gte: todayStart } }, _sum: { amount: true }, _count: true }),
        this.prisma.balanceLog.aggregate({ where: { type: 1, createdAt: { gte: monthFrom, lt: monthTo } }, _sum: { amount: true }, _count: true }),
        this.prisma.user.count({ where: { deletedAt: null, role: 1 } }),
        this.extraPaymentsBetween(todayStart, todayEnd),
        this.extraPaymentsBetween(monthFrom, monthTo),
      ]);
    const netOf = (o: any, rc: any) =>
      (o._sum.paidAmount || 0) + ((rc?._sum?.amount) || 0);
    const sumExtra = (list: any[]) => list.reduce((s, x) => s + (Number(x.amount) || 0), 0);
    return {
      dailyRevenue: netOf(daily, dailyRecharge) + sumExtra(extraDaily),
      // 到账笔数：外部收款订单 + 充值 + 重复/异常到账
      dailyOrders: daily._count + dailyRecharge._count + extraDaily.length,
      monthlyRevenue: netOf(monthly, monthlyRecharge) + sumExtra(extraMonthly),
      monthlyOrders: monthly._count + monthlyRecharge._count + extraMonthly.length,
      totalUsers,
    };
  }

  // 到账流水明细：与 statsOverview 同一口径（订单外部收款 / 充值到账），供工作台点卡片逐笔对账。
  async ledger(rangeRaw?: string) {
    const range = String(rangeRaw || 'today').trim();
    let from: Date;
    let to: Date;
    if (range === 'today') {
      const todayStart = beijingStartOfDay();
      from = todayStart;
      to = new Date(todayStart.getTime() + 86400000);
    } else if (range === 'month') {
      const m = beijingMonthRange();
      from = m.from;
      to = m.to;
    } else {
      throw new BizError(ErrorCode.VALIDATION_ERROR, 'range 仅支持 today/month');
    }
    // 流水是“完整事件账”：外部收款（含当日确认收款后又撤销的单）+ 充值到账 + 异常重复到账，逐笔可核对。
    // 小店不做退款功能：没有退款行，也没有退款合计。
    const [orders, recharges, groups, txs] = await Promise.all([
      this.prisma.order.findMany({
        // 今天发生过真实现金收款的单（微信/线下现金），不限当前状态：被撤销/取消的也列出并标 cancelled
        // 余额单（payMethod=2）不在其列：钱已在充值日计入，再列一次会重复算收入
        where: { payTime: { gte: from, lt: to }, payMethod: { in: [1, 9] }, paidAmount: { gt: 0 } },
        orderBy: { payTime: 'desc' },
        take: 300,
        select: {
          id: true, orderNo: true, paidAmount: true, payMethod: true, payTime: true, status: true, payTradeNo: true,
          user: { select: { id: true, nickname: true, phoneTail: true } },
        },
      }),
      // 充值到账（在线微信充值 + 后台充值收款都是 balance_log type=1；type=4 是手动调整不计收入）
      this.prisma.balanceLog.findMany({
        where: { type: 1, createdAt: { gte: from, lt: to } },
        orderBy: { createdAt: 'desc' },
        take: 300,
        select: {
          id: true, amount: true, remark: true, createdAt: true,
          user: { select: { id: true, nickname: true, phoneTail: true } },
        },
      }),
      // 已知的组支付单号：异常到账筛选时要把“正常组回调”排除掉
      this.prisma.orderGroup.findMany({
        where: { payTradeNo: { not: null }, payTime: { gte: from, lt: to } },
        select: { payTradeNo: true },
      }),
      // 候选异常到账：微信支付流水里，扣掉正常订单/组已认领的 tradeNo 后剩下的。
      // 余额支付单号以 BAL 开头，钱已在充值日计入，排除。
      this.prisma.paymentTransaction.findMany({
        where: {
          type: 1, status: 2,
          tradeNo: { not: { startsWith: 'BAL' } },
          finishedAt: { gte: from, lt: to },
        },
        orderBy: { finishedAt: 'desc' },
        take: 300,
        select: { id: true, orderId: true, amount: true, tradeNo: true, finishedAt: true },
      }),
    ]);
    const knownTradeNos = new Set<string>();
    for (const o of orders as any[]) if (o.payTradeNo) knownTradeNos.add(o.payTradeNo);
    for (const g of groups as any[]) if (g.payTradeNo) knownTradeNos.add(g.payTradeNo);
    // 同一单被重复收钱（微信+现金/余额、或两笔微信）时，订单的 payTradeNo 只记一笔，
    // 另一笔只落在 payment_transactions 里。它不在这两个已知集合里 → 单独列成异常到账。
    const extraPayments = (txs as any[]).filter((t) => t.tradeNo && !knownTradeNos.has(t.tradeNo));
    const PAY_TEXT: Record<number, string> = { 1: '微信', 9: '线下现金' };
    // 三类合并为统一流水，按时间倒序（最新在上），方便逐笔顺着时间核对
    const entries: any[] = [
      ...orders.map((o: any) => ({
        kind: 'order',
        id: o.id,
        time: o.payTime,
        refNo: o.orderNo,
        amount: o.paidAmount || 0,
        payText: PAY_TEXT[o.payMethod] || `方式${o.payMethod}`,
        cancelled: !(o.status === 2 || o.status === 8),
        user: o.user?.nickname || '顾客',
      })),
      ...recharges.map((r: any) => ({
        kind: 'recharge',
        id: r.id,
        time: r.createdAt,
        refNo: r.remark || '充值',
        amount: r.amount || 0,
        user: r.user?.nickname || '顾客',
      })),
      ...extraPayments.map((t: any) => ({
        kind: 'exception',
        id: t.id,
        orderId: t.orderId,
        time: t.finishedAt,
        refNo: t.tradeNo,
        amount: t.amount || 0,
        payText: '重复/异常到账',
        cancelled: false,
        user: '异常到账',
      })),
    ];
    entries.sort((a: any, b: any) => new Date(b.time).getTime() - new Date(a.time).getTime());
    const sum = (k: string) => entries.filter((e: any) => e.kind === k).reduce((s: number, e: any) => s + (e.amount || 0), 0);
    return {
      range,
      entries,
      totals: {
        income: sum('order') + sum('recharge') + sum('exception'),
        recharge: sum('recharge'),
        net: sum('order') + sum('recharge') + sum('exception'),
      },
    };
  }

  // 热销/滞销：按付款日，跟 statsOverview 同一套北京时间边界。营收卡不跟 range 走。
  async statsProducts(rangeRaw?: string) {
    const range = String(rangeRaw || '7d').trim();
    if (!['today', '7d', 'month'].includes(range)) throw new BizError(ErrorCode.VALIDATION_ERROR, '时间范围不对');
    const todayStart = beijingStartOfDay();
    const dayMs = 86400000;
    let from: Date;
    let to: Date;
    if (range === 'today') {
      from = todayStart;
      to = new Date(todayStart.getTime() + dayMs);
    } else if (range === '7d') {
      from = new Date(todayStart.getTime() - 6 * dayMs);
      to = new Date(todayStart.getTime() + dayMs);
    } else {
      const m = beijingMonthRange();
      from = m.from;
      to = m.to;
    }

    const paidStatuses = { in: [2, 8] };
    const [orders, products] = await Promise.all([
      this.prisma.order.findMany({
        where: { payTime: { gte: from, lt: to }, status: paidStatuses },
        select: { items: { select: { productId: true, qty: true, subtotal: true, productSnapshot: true } } },
      }),
      this.prisma.product.findMany({
        select: {
          id: true,
          name: true,
          isActive: true,
          createdAt: true,
          contactOnly: true,
          categoryRel: { select: { weekday: true } },
        },
      }),
    ]);

    const sold = new Map<number, { qty: number; amount: number; snapName: string }>();
    for (const o of orders) {
      for (const it of o.items || []) {
        const cur = sold.get(it.productId) || { qty: 0, amount: 0, snapName: '' };
        cur.qty += it.qty || 0;
        cur.amount += it.subtotal || 0;
        if (!cur.snapName) {
          const snap = it.productSnapshot as { name?: string } | null;
          cur.snapName = (snap && typeof snap === 'object' ? String(snap.name || '') : '') || '';
        }
        sold.set(it.productId, cur);
      }
    }
    const prodById = new Map<number, any>(products.map((p: any) => [p.id, p]));
    const totalQty = [...sold.values()].reduce((s, x) => s + x.qty, 0);
    const hot = [...sold.entries()]
      .map(([productId, v]) => {
        const p = prodById.get(productId);
        return {
          productId,
          name: p?.name || v.snapName || `商品#${productId}`,
          qty: v.qty,
          amount: v.amount,
          isActive: p ? p.isActive : 0,
        };
      })
      .sort((a, b) => b.qty - a.qty || b.amount - a.amount);

    const hasOrders = orders.length > 0;
    // 供应日只算已经过去的天：本月后半截还没到，不能拿来判断「有机会卖却没卖掉」
    const weekdayUntil = new Date(Math.min(to.getTime(), todayStart.getTime() + dayMs));
    const weekdays = new Set<number>();
    for (let t = from.getTime(); t < weekdayUntil.getTime(); t += dayMs) {
      const { year, month, day } = beijingYmd(new Date(t));
      weekdays.add(new Date(Date.UTC(year, month - 1, day)).getUTCDay());
    }
    const oldEnough = new Date(Date.now() - 7 * dayMs);
    const slow = hasOrders
      ? products
          .filter((p: any) => {
            if (p.isActive !== 1) return false;
            if (p.contactOnly === 1) return false;
            if (p.createdAt > oldEnough) return false;
            if ((sold.get(p.id)?.qty || 0) > 0) return false;
            const wd = p.categoryRel?.weekday;
            if (wd != null && !weekdays.has(Number(wd))) return false;
            return true;
          })
          .map((p: any) => ({
            productId: p.id,
            name: p.name,
            weekday: p.categoryRel?.weekday ?? null,
          }))
      : [];

    return { range, from, to, hasOrders, totalQty, hot, slow };
  }

  /** 后台展示用：解开加密手机号；解不开就当没号 */
  protected decryptPhoneSafe(encrypted?: string | null): string | null {
    return decryptPhone(encrypted);
  }
}
