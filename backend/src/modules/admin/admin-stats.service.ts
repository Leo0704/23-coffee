// admin 统计/台账域：工作台 dashboard、营收统计、到账流水、热销/滞销。
// 从 admin.service.ts 拆出（P2 重构：只搬家不改逻辑）。这些全是「算钱的账」，口径必须一致。
// 小店不做退款功能：退款相关接口/统计已删除（异常到账只落流水并提醒店主人工核对）。

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { serveText, SERVE } from '../../common/utils/serve';
import { beijingMonthRange, beijingStartOfDay, beijingYmd } from '../../common/utils/beijing-time';
import { decryptPhone } from './admin.helpers';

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
    const passOk = username === adminUser && verifyScryptHash(password, passHash);
    // 登录限流：同一来源 IP + 账号连续猜错 5 次锁 15 分钟，防密码爆破
    // 键带 IP 维度：公网扫描/多来源慢速爆破不会累积到同一账号头上把店主锁死；
    // 每次计数都刷新过期时间（15 分钟无新失败自动衰减，误触发的失败不会永久在账）。
    const failKey = `admin:fail:${ip}:${username}`;
    const locked = Number((await this.redis.get(failKey)) || 0);
    // 已锁定时：密码正确仍放行并清计数（真店主不会因为别人试探而被挡在外面）；错密码继续累计
    if (locked >= MAX_FAILS && !passOk) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '尝试次数过多，请 15 分钟后再试');
    }
    // 密码错误：计数并进入锁窗（正确密码已在上面放行）
    if (!passOk) {
      await this.redis.incr(failKey);
      await this.redis.raw.expire(failKey, LOCK_SECONDS);
      throw new BizError(ErrorCode.JWT_INVALID);
    }
    await this.redis.del(failKey);
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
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
      // 做单的人要一眼看全：至少列前三样，别只给第一样 +「等 N 件」
      const names = (o.items || []).map((it: any) => it.productSnapshot?.name).filter(Boolean);
      const shown = names.slice(0, 3).join('、');
      const more = names.length > 3 || qty > names.length;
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
        _itemsText: names.length ? `${shown}${more ? ` 等${qty}件` : ''}` : (qty ? `共${qty}件` : ''),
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

  async unfinishedPreorders() {
    const cats = await this.prisma.category.findMany({ where: { preorder: 1 }, select: { id: true } });
    const catIds = cats.map((c: any) => c.id);
    if (!catIds.length) return { count: 0, list: [] };
    const list = await this.prisma.order.findMany({
      where: {
        status: 2,
        deletedAt: null,
        items: { some: { product: { categoryId: { in: catIds } } } },
      },
      select: { id: true, orderNo: true },
      orderBy: { payTime: 'asc' },
      take: 50,
    });
    return { count: list.length, list };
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
    const [daily, monthly, dailyRecharge, monthlyRecharge, totalUsers] =
      await Promise.all([
        this.prisma.order.aggregate({ where: orderPaidWhere(todayStart) as any, _sum: { paidAmount: true }, _count: true }),
        this.prisma.order.aggregate({ where: orderPaidWhere(monthFrom, monthTo) as any, _sum: { paidAmount: true }, _count: true }),
        this.prisma.balanceLog.aggregate({ where: { type: 1, createdAt: { gte: todayStart } }, _sum: { amount: true }, _count: true }),
        this.prisma.balanceLog.aggregate({ where: { type: 1, createdAt: { gte: monthFrom, lt: monthTo } }, _sum: { amount: true }, _count: true }),
        this.prisma.user.count({ where: { deletedAt: null, role: 1 } }),
      ]);
    const netOf = (o: any, rc: any) =>
      (o._sum.paidAmount || 0) + ((rc?._sum?.amount) || 0);
    return {
      dailyRevenue: netOf(daily, dailyRecharge),
      dailyOrders: daily._count + dailyRecharge._count, // 到账笔数：外部收款订单 + 充值笔数
      monthlyRevenue: netOf(monthly, monthlyRecharge),
      monthlyOrders: monthly._count + monthlyRecharge._count,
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
    // 流水是“完整事件账”：外部收款（含当日确认收款后又撤销的单）+ 充值到账，逐笔可核对。
    // 小店不做退款功能：没有退款行，也没有退款合计。
    const [orders, recharges] = await Promise.all([
      this.prisma.order.findMany({
        // 今天发生过真实现金收款的单（微信/线下现金），不限当前状态：被撤销/取消的也列出并标 cancelled
        // 余额单（payMethod=2）不在其列：钱已在充值日计入，再列一次会重复算收入
        where: { payTime: { gte: from, lt: to }, payMethod: { in: [1, 9] }, paidAmount: { gt: 0 } },
        orderBy: { payTime: 'desc' },
        take: 300,
        select: {
          id: true, orderNo: true, paidAmount: true, payMethod: true, payTime: true, status: true,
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
    ]);
    const PAY_TEXT: Record<number, string> = { 1: '微信', 9: '线下现金' };
    // 两类合并为统一流水，按时间倒序（最新在上），方便逐笔顺着时间核对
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
    ];
    entries.sort((a: any, b: any) => new Date(b.time).getTime() - new Date(a.time).getTime());
    const sum = (k: string) => entries.filter((e: any) => e.kind === k).reduce((s: number, e: any) => s + (e.amount || 0), 0);
    return {
      range,
      entries,
      totals: { income: sum('order') + sum('recharge'), recharge: sum('recharge'), net: sum('order') + sum('recharge') },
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
