import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { signToken } from '../../common/utils/jwt';
import { Errors } from '../../common/utils/business';
import { serveText, SERVE } from '../../common/utils/serve';
import { genInvitationCode } from '../../common/utils/id';
import { aesDecrypt, aesEncrypt, hashPhone, maskPhone } from '../../common/utils/crypto';
import { ProductService } from '../product/product.service';
import { OrderService } from '../order/order.service';
import { ShopService } from '../shop/shop.service';
import { beijingDateOnlyToUtc, beijingMonthRange, beijingStartOfDay, beijingYmd, beijingYmdOfUtc } from '../../common/utils/beijing-time';
import { getLogger } from '../../common/logger/logger';

const logger = getLogger('Admin');

/** 校验 ADMIN_PASS_HASH（格式 scrypt:<saltB64>:<hashB64>），timingSafeEqual 防时序侧信道 */
function verifyScryptHash(password: string, stored: string): boolean {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !parts[2]) return false;
  try {
    const salt = Buffer.from(parts[1], 'base64');
    const expected = Buffer.from(parts[2], 'base64');
    const actual = crypto.scryptSync(password, salt, expected.length);
    return expected.length > 0 && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

const MAX_FAILS = 5;
const LOCK_SECONDS = 15 * 60;

// Prisma TIME 读成 1970 Date，UTC 时刻即营业时刻
function hhmmOf(v: any): string {
  if (!v) return '';
  const s = v instanceof Date ? v.toISOString() : String(v);
  const m = s.match(/(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : '';
}
function minutesOf(hhmm: string): number {
  const [h, m] = String(hhmm).slice(0, 5).split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}
function parseHHmm(raw: string, label: string): Date {
  const s = String(raw || '').slice(0, 5);
  if (!/^\d{2}:\d{2}$/.test(s)) throw Errors.paramInvalid(`${label}格式不对，用 10:00 这种`);
  const [h, m] = s.split(':').map(Number);
  if (h > 23 || m > 59) throw Errors.paramInvalid(`${label}格式不对`);
  return new Date(Date.UTC(1970, 0, 1, h, m, 0));
}

@Injectable()
export class AdminService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private product: ProductService,
    private order: OrderService,
    private shop: ShopService,
  ) {}

  async login(username: string, password: string, ip = '') {
    const adminUser = process.env.ADMIN_USER || 'admin';
    // 系统未上线、无存量账号：只认 scrypt 哈希（ADMIN_PASS_HASH），不接受也不兼容明文
    const passHash = process.env.ADMIN_PASS_HASH || '';
    if (!passHash) {
      // 未配置哈希直接拒登，不给任何默认密码，并给出可执行指引
      throw Errors.paramInvalid('后台密码哈希未配置：请在 .env 设置 ADMIN_PASS_HASH（cd backend && node scripts/gen-admin-hash.js \'你的密码\'）');
    }
    const passOk = username === adminUser && verifyScryptHash(password, passHash);
    // 登录限流：同一来源 IP + 账号连续猜错 5 次锁 15 分钟，防密码爆破
    // 键带 IP 维度：公网扫描/多来源慢速爆破不会累积到同一账号头上把店主锁死；
    // 每次计数都刷新过期时间（15 分钟无新失败自动衰减，误触发的失败不会永久在账）。
    const failKey = `admin:fail:${ip}:${username}`;
    const locked = Number((await this.redis.get(failKey)) || 0);
    // 已锁定时：密码正确仍放行并清计数（真店主不会因为别人试探而被挡在外面）；错密码继续累计
    if (locked >= MAX_FAILS && !passOk) {
      throw Errors.paramInvalid('尝试次数过多，请 15 分钟后再试');
    }
    // 密码错误：计数并进入锁窗（正确密码已在上面放行）
    if (!passOk) {
      const fails = await this.redis.incr(failKey);
      await this.redis.raw.expire(failKey, LOCK_SECONDS);
      throw Errors.authFail();
    }
    await this.redis.del(failKey);
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    const uid = shop?.bakerId || 1;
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
    const notDeleted = { deletedAt: null };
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
      const name = o.items?.[0]?.productSnapshot?.name;
      const serveType = Number(o.serveType);
      const pickupDate = dateStr(o.pickupDate);
      return {
        id: o.id,
        orderNo: o.orderNo,
        status: o.status,
        deliveryType: o.deliveryType,
        serveType,
        _serveText: serveText(serveType),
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
        _itemsText: qty > 1 ? (name ? `${name} 等${qty}件` : `共${qty}件`) : (name || ''),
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

  /**
   * 线下退款的“有效扣减”计算：只扣会真实影响净到账的退款，避免“同日收款又撤销”的单被两头扣。
   * 规则：窗口内登记了线下退款的单，若收款发生在更早窗口（已计入历史到账）或订单仍在池（售后型，池内已计入 +收款），
   * 则这次退款确是从已入账的钱退出去 → 扣。
   * 例外：收款与撤销发生在同一窗口且订单已被撤出池（status∉{2,8}）——这笔收款从未计入本窗口，退款也不单边扣
   * （收支相抵为 0），否则会凭空多扣（例如：同一分钟“确认收款→撤销退款”的收银台现金单）。
   */
  private async effectiveManualRefunds(from: Date, to?: Date) {
    const refunds = await this.prisma.manualRefund.findMany({
      where: { createdAt: { gte: from, ...(to ? { lt: to } : {}) } },
      orderBy: { createdAt: 'desc' },
      take: 300,
      select: { id: true, orderId: true, groupId: true, amount: true, refNo: true, note: true, createdAt: true },
    });
    if (!refunds.length) return { amount: 0, refunds: [] };
    const orderIds = [...new Set(refunds.map((r: any) => r.orderId).filter(Boolean))];
    const groupIds = [...new Set(refunds.map((r: any) => r.groupId).filter(Boolean))];
    const [orders, groupOrders] = await Promise.all([
      orderIds.length ? this.prisma.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, status: true, payTime: true } }) : Promise.resolve([]),
      groupIds.length
        ? this.prisma.order.findMany({ where: { groupId: { in: groupIds } }, select: { groupId: true, status: true, payTime: true } })
        : Promise.resolve([]),
    ]);
    const omap = new Map(orders.map((o: any) => [o.id, o]));
    const byGroup = new Map<number, any[]>();
    for (const o of groupOrders) {
      const arr = byGroup.get(o.groupId) || [];
      arr.push(o);
      byGroup.set(o.groupId, arr);
    }
    const inWindow = (t?: Date | null) => !!t && t.getTime() >= from.getTime() && (to == null || t.getTime() < to.getTime());
    const inPool = (s?: number | null) => s === 2 || s === 8;
    const kept: any[] = [];
    let amount = 0;
    for (const r of refunds) {
      let skip = false;
      if (r.orderId) {
        const o = omap.get(r.orderId);
        if (o) skip = !inPool(o.status) && inWindow(o.payTime);
      } else if (r.groupId) {
        const subs = byGroup.get(r.groupId) || [];
        const anyInPool = subs.some((o: any) => inPool(o.status));
        skip = !anyInPool && subs.some((o: any) => inWindow(o.payTime));
      }
      if (skip) continue;
      kept.push(r);
      amount += r.amount || 0;
    }
    return { amount, refunds: kept };
  }

  async statsOverview() {
    // 统计 = 算钱的账。口径：只算今天真正流进店里的钱：
    //   订单外部收款（微信/线下现金等）
    //   − 线下人工退款（manual_refunds：店主真金白银退出去的钱）
    // 时间边界按“钱哪天到账算哪天”，用北京时间，不依赖服务器时区。
    const todayStart = beijingStartOfDay();
    const { from: monthFrom, to: monthTo } = beijingMonthRange();
    const paidStatuses = { in: [2, 8] };
    // 排除非真到账：0元单 paidAmount=0 也不是到账。
    const orderPaidWhere = (from: Date, to?: Date) => ({
      payTime: { gte: from, ...(to ? { lt: to } : {}) },
      status: paidStatuses,
      payMethod: { notIn: [0] },
    });
    const [daily, monthly, dailyRefund, monthlyRefund, totalUsers] =
      await Promise.all([
        this.prisma.order.aggregate({ where: orderPaidWhere(todayStart) as any, _sum: { paidAmount: true }, _count: true }),
        this.prisma.order.aggregate({ where: orderPaidWhere(monthFrom, monthTo) as any, _sum: { paidAmount: true }, _count: true }),
        this.effectiveManualRefunds(todayStart),
        this.effectiveManualRefunds(monthFrom, monthTo),
        this.prisma.user.count({ where: { deletedAt: null, role: 1 } }),
      ]);
    const netOf = (o: any, rf: any) =>
      (o._sum.paidAmount || 0) - ((rf?.amount ?? rf?._sum?.amount) || 0);
    return {
      dailyRevenue: netOf(daily, dailyRefund),
      dailyOrders: daily._count,
      monthlyRevenue: netOf(monthly, monthlyRefund),
      monthlyOrders: monthly._count,
      totalUsers,
    };
  }

  // 到账流水明细：与 statsOverview 同一口径（订单外部收款 / 线下退款），供工作台点卡片逐笔对账。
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
      throw Errors.paramInvalid('range 仅支持 today/month');
    }
    // 流水是“完整事件账”：收款（含当日内确认收款后又撤销的）、退款全部列出，便于逐笔核对。
    // 已撤销实收单（refunded）与其对应的退款台账一进一出相抵，合计与卡片净到账仍一致。
    const [orders, refundRows] = await Promise.all([
      this.prisma.order.findMany({
        // 今天发生过真实现金收款的单（微信/线下现金），不限当前状态：被撤销/取消的也列出并标 refunded
        where: { payTime: { gte: from, lt: to }, payMethod: { in: [1, 9] }, paidAmount: { gt: 0 } },
        orderBy: { payTime: 'desc' },
        take: 300,
        select: {
          id: true, orderNo: true, paidAmount: true, payMethod: true, payTime: true, status: true,
          user: { select: { id: true, nickname: true, phoneTail: true } },
        },
      }),
      this.prisma.manualRefund.findMany({
        where: { createdAt: { gte: from, lt: to } },
        orderBy: { createdAt: 'desc' },
        take: 300,
        select: { id: true, refNo: true, amount: true, note: true, createdAt: true },
      }),
    ]);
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
        refunded: !(o.status === 2 || o.status === 8),
        user: o.user?.nickname || '顾客',
      })),
      ...refundRows.map((f: any) => ({
        kind: 'refund',
        id: f.id,
        time: f.createdAt,
        refNo: f.refNo,
        amount: f.amount || 0,
        note: f.note || '',
      })),
    ];
    entries.sort((a: any, b: any) => new Date(b.time).getTime() - new Date(a.time).getTime());
    const sum = (k: string) => entries.filter((e: any) => e.kind === k).reduce((s: number, e: any) => s + (e.amount || 0), 0);
    return {
      range,
      entries,
      totals: { income: sum('order'), refund: sum('refund'), net: sum('order') - sum('refund') },
    };
  }

  // 热销/滞销：按付款日，跟 statsOverview 同一套北京时间边界。营收卡不跟 range 走。
  async statsProducts(rangeRaw?: string) {
    const range = String(rangeRaw || '7d').trim();
    if (!['today', '7d', 'month'].includes(range)) throw Errors.paramInvalid('时间范围不对');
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

  // ---------- 店铺 ----------
  async getShop() {
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    return {
      ...shop,
      pickupStart: hhmmOf(shop.pickupStart),
      pickupEnd: hhmmOf(shop.pickupEnd),
      qqMapKey: process.env.QQ_MAP_KEY || '',
      qqMapReferer: process.env.QQ_MAP_REFERER || '23coffee',
    };
  }

  async updateShop(userId: number, dto: any) {
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    const data: any = { ...dto };
    if (dto.pickupStart !== undefined) data.pickupStart = parseHHmm(dto.pickupStart, '开门时间');
    if (dto.pickupEnd !== undefined) data.pickupEnd = parseHHmm(dto.pickupEnd, '打烊时间');
    if (data.pickupStart && data.pickupEnd) {
      const a = minutesOf(dto.pickupStart);
      const b = minutesOf(dto.pickupEnd);
      // 不跨天营业：打烊必须晚于开门（如 10:00~20:00），从源头禁止凌晨跨天配置
      if (b <= a) throw Errors.paramInvalid('打烊时间必须晚于开门时间');
    }
    delete data.pickupSlots;
    delete data.qqMapKey;
    delete data.qqMapReferer;
    await this.shop.update(userId, shop.id, data);
    return { ok: true };
  }

  // ---------- 产品 ----------
  async listProducts() {
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    if (!shop) return [];
    const list = await this.product.adminList(shop.id);
    if (!list.length) return list;
    // 配方数：product_materials 与 products 无 Prisma 关系声明，无法 include._count，单独 groupBy 再合并
    const rows = await this.prisma.productMaterial.groupBy({
      by: ['productId'],
      _count: { _all: true },
    });
    const countBy = new Map(rows.map((r: any) => [r.productId, r._count._all]));
    return list.map((p: any) => ({ ...p, recipeCount: countBy.get(p.id) || 0 }));
  }

  async getProduct(id: number) {
    return this.product.detail(id);
  }

  async createProduct(userId: number, dto: any) {
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    return this.product.create(userId, { ...dto, shopId: shop.id });
  }

  async updateProduct(userId: number, id: number, dto: any) {
    return this.product.update(userId, id, dto);
  }

  async toggleProduct(userId: number, id: number) {
    return this.product.toggleActive(userId, id);
  }

  // ---------- 订单 ----------
  async listOrders(status?: string, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = { deletedAt: null };
    if (status) {
      const arr = status.split(',').map((s) => Number(s)).filter((n) => Number.isInteger(n));
      if (arr.length) where.status = { in: arr };
    }
    const onlyPaid = where.status?.in?.length === 1 && where.status.in[0] === 2;
    const [list, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: onlyPaid
          ? [{ pickupDate: 'asc' }, { pickupTimeStart: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }]
          : { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          items: true,
          shop: true,
          user: { select: { id: true, nickname: true, phoneEncrypted: true, role: true } },
        },
      }),
      this.prisma.order.count({ where }),
    ]);
    return {
      list: list.map((o: any) => this.decorateAdminOrder(o)),
      total,
      page,
      pageSize,
      hasMore: page * pageSize < total,
    };
  }

  async getOrder(id: number) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: true,
        shop: true,
        user: { select: { id: true, nickname: true, phoneEncrypted: true, role: true } },
        statusLogs: { orderBy: { createdAt: 'asc' } },
        orderGroup: { select: { id: true, status: true } },
      },
    });
    if (!order) return null;
    const decorated = this.decorateAdminOrder(order);
    // 组合单：暴露组状态给前端（组 2/10 才可整组登记退款）
    decorated._groupStatus = order.orderGroup?.status;
    // 收银台挂单标记（先打印后收款）：有待付款 + 挂单日志时暴露给前端展示「确认收款」
    decorated._cashHold = order.status === 1 && (order.statusLogs || []).some((l: any) => l.note === 'admin-cash-hold');
    return decorated;
  }

  private decorateAdminOrder(o: any) {
    const { user, ...rest } = o;
    // TIME 列读回为 UTC 基准 Date，用 toISOString 口径（本地串会错 8 小时）
    const fmt = (v: any) => { const m = String(v instanceof Date ? v.toISOString() : (v ?? '')).match(/(\d{2}):(\d{2})/); return m ? `${m[1]}:${m[2]}` : ''; };
    const serveType = Number(o.serveType);
    return {
      ...rest,
      serveType,
      _serveText: serveText(serveType),
      _pickupStart: fmt(o.pickupTimeStart),
      _pickupEnd: fmt(o.pickupTimeEnd),
      _member: {
        id: o.userId,
        name: user?.nickname || '',
        phone: this.decryptPhone(user?.phoneEncrypted),
        staff: Number(user?.role) === 2,
      },
    };
  }

  async changeOrderStatus(userId: number, id: number, newStatus: number, note?: string) {
    return this.order.changeStatus(userId, id, newStatus, note);
  }

  /** 退款登记台账（核算用）：时间倒序 + 总笔数/总金额 */
  async listManualRefunds(page = 1, pageSize = 50) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 200);
    const [rows, total, sumAgg] = await Promise.all([
      this.prisma.manualRefund.findMany({ orderBy: { id: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.manualRefund.count(),
      this.prisma.manualRefund.aggregate({ _sum: { amount: true } }),
    ]);
    const uids = [...new Set(rows.map((r: any) => r.operatorId))];
    const users = uids.length
      ? await this.prisma.user.findMany({ where: { id: { in: uids } }, select: { id: true, nickname: true } })
      : [];
    const nameById = new Map(users.map((u2: any) => [u2.id, u2.nickname || '']));
    return {
      list: rows.map((r: any) => ({ ...r, operatorName: nameById.get(r.operatorId) || `#${r.operatorId}` })),
      total,
      totalAmount: Number(sumAgg._sum?.amount ?? 0),
      page,
      pageSize,
    };
  }

  /** 线下人工退款登记：店主已在线下把钱退给顾客（微信/现金均可），系统只记账 + 收尾，不做任何线上退款。
   *  适用：已收款项的订单（paidAmount>0：微信/现金/会员代点等），含待取撤销(status2)、晚到已取消(status10)、已完成售后(status8)。
   *  登记 = 记录金额台账 + 待取单撤销并回补库存/产能。
   *  金额须为订单应收全额（暂不支持部分退）。 */
  async registerManualRefund(uid: number, dto: { refType?: string; refId?: number; amount?: number; note?: string }) {
    const amount = Number(dto.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw Errors.paramInvalid('请填写正确的退款金额');
    const refId = Number(dto.refId);
    if (!Number.isInteger(refId) || refId <= 0) throw Errors.paramInvalid('退款对象无效');
    const note = String(dto.note ?? '').trim().slice(0, 200) || null;
    if (dto.refType === 'group') return this.registerGroupManualRefund(uid, refId, amount, note);
    if (dto.refType !== undefined && dto.refType !== 'order') throw Errors.paramInvalid('退款对象只能是 order 或 group');

    const order = await this.prisma.order.findUnique({
      where: { id: Number(dto.refId) },
      include: { items: { select: { productId: true, qty: true } } },
    });
    if (!order) throw Errors.orderNotFound();
    const paid = order.paidAmount ?? order.finalAmount ?? 0;
    if (paid <= 0) throw Errors.paramInvalid('该订单无已收款项，无需退款登记');
    if (order.groupId) throw Errors.paramInvalid('组合单的子单请整组登记退款');
    if (![2, 8, 10].includes(order.status)) throw Errors.paramInvalid('该订单当前状态不可退款登记');
    if (amount !== paid) throw Errors.paramInvalid(`线下退款需按应收全额 ¥${(paid / 100).toFixed(2)} 登记（暂不支持部分退）`);
    const dup = await this.prisma.manualRefund.findFirst({ where: { orderId: order.id } });
    if (dup) throw Errors.paramInvalid('该订单已登记过退款，请勿重复登记');

    // 登记顺序：先撤销回补、全部成功后才落台账（对齐 cancel 路径「失败可重试」语义）。
    // 若先落台账，唯一约束会让「台账在、订单回 2」的失败重试被拦死；崩溃窗口自洽：
    // 回补成功、落台账前崩溃 → 订单已 10、库存已回、无台账 → 重试仅补落台账，幂等收敛。
    if (order.status === 2) {
      const u = await this.prisma.order.updateMany({
        where: { id: order.id, status: 2 },
        data: { status: 10, cancelledAt: new Date() },
      });
      if (u.count === 1) {
        const items = (order.items || []).map((it: any) => ({ productId: it.productId, qty: it.qty }));
        try {
          await this.order.restoreAfterPaidRefund(order, items);
        } catch (e) {
          // 回补失败：回滚订单回待取（此时尚无台账，重试走完整流程）
          await this.prisma.order.updateMany({ where: { id: order.id, status: 10 }, data: { status: 2, cancelledAt: null } });
          logger.error({ orderId: order.id, err: e?.message || e }, 'manual-refund restore');
          throw Errors.paramInvalid('退款登记失败（库存回补异常），请重试');
        }
        await this.prisma.orderStatusLog.create({
          data: { orderId: order.id, fromStatus: 2, toStatus: 10, operatorType: 3, operatorId: uid, note: 'manual-refund-cancel' },
        });
      }
    }

    try {
      await this.prisma.manualRefund.create({
        data: { orderId: order.id, refNo: order.orderNo, amount, note, operatorId: uid },
      });
    } catch (e: any) {
      // 并发窗口数据库兑底（@@unique([orderId])）：check-then-act 拦不住双端同时登记
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw Errors.paramInvalid('该订单已登记过退款，请勿重复登记');
      }
      throw e;
    }
    await this.prisma.orderStatusLog.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: order.status, operatorType: 3, operatorId: uid, note: 'manual-refund-registered' },
    });
    return { ok: true, orderId: order.id, amount };
  }

  /** 组合单整组线下退款登记（含晚到已取消组 status10）：组置取消 + 逐子单撤销回补。
   *  组合单统一整组全额登记（暂不支持部分退）。 */
  private async registerGroupManualRefund(uid: number, groupId: number, amount: number, note: string | null) {
    const g = await this.prisma.orderGroup.findUnique({
      where: { id: groupId },
      include: {
        orders: {
          where: { deletedAt: null },
          include: { items: { select: { productId: true, qty: true } } },
        },
      },
    });
    if (!g) throw Errors.orderNotFound();
    const paid = g.paidAmount ?? g.finalAmount ?? 0;
    if (paid <= 0) throw Errors.paramInvalid('该组合单无已收款项，无需退款登记');
    if (![2, 10].includes(g.status)) throw Errors.paramInvalid('该组合单当前状态不可退款登记');
    if (amount !== paid) throw Errors.paramInvalid(`组合单退款需按整组应收 ¥${(paid / 100).toFixed(2)} 全额登记（暂不支持部分退）`);
    const dup = await this.prisma.manualRefund.findFirst({ where: { groupId: g.id } });
    if (dup) throw Errors.paramInvalid('该组合单已登记过退款，请勿重复登记');

    // 与单订单一致：先撤销回补、成功后才落台账（唯一约束兑底并发）
    await this.prisma.orderGroup.updateMany({
      where: { id: g.id, status: 2 },
      data: { status: 10 },
    });
    const subs = g.orders || [];
    for (const s of subs) {
      // 未激活残留子单：直接清尾
      if (s.status === 1) {
        await this.prisma.order.updateMany({ where: { id: s.id, status: 1 }, data: { status: 10, cancelledAt: new Date() } });
        continue;
      }
      if (s.status === 2) {
        const u = await this.prisma.order.updateMany({
          where: { id: s.id, status: 2 },
          data: { status: 10, cancelledAt: new Date() },
        });
        if (u.count === 1) {
          const items = (s.items || []).map((it: any) => ({ productId: it.productId, qty: it.qty }));
          try {
            await this.order.restoreAfterPaidRefund(s, items);
          } catch (e: any) {
            // 组单任一子单回补失败：整组回滚（组回 2、子单回 2），无台账，重试走完整流程
            await this.prisma.orderGroup.updateMany({ where: { id: g.id, status: 10 }, data: { status: 2 } });
            await this.prisma.order.updateMany({
              where: { groupId: g.id, status: 10, id: { in: subs.map((x: any) => x.id) } },
              data: { status: 2, cancelledAt: null },
            });
            logger.error({ orderId: s.id, err: e?.message || e }, 'manual-refund group sub restore');
            throw Errors.paramInvalid('退款登记失败（库存回补异常），请重试');
          }
          await this.prisma.orderStatusLog.create({
            data: { orderId: s.id, fromStatus: 2, toStatus: 10, operatorType: 3, operatorId: uid, note: 'manual-refund-cancel' },
          });
        }
      }
    }

    try {
      await this.prisma.manualRefund.create({
        data: { groupId: g.id, refNo: g.groupNo, amount, note, operatorId: uid },
      });
    } catch (e: any) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw Errors.paramInvalid('该组合单已登记过退款，请勿重复登记');
      }
      throw e;
    }
    return { ok: true, groupId: g.id, amount };
  }

  /** 收银台「确认收款」：把挂单（先打印后收款）置为已付款，透传订单服务 */
  async confirmCashCollect(uid: number, id: number) {
    return this.order.confirmCashCollect(uid, id);
  }

  // 管理员替到店顾客下单（现金/扫码已收，只留记录）：
  // - 顾客到店不通过小程序下单，店员在后台建单并标记已收款
  // - 复用下单全部校验（商品上架/库存/产能/时段），但走 paidByAdmin：
  //   直接置为已付款(payMethod=9 线下收款)，不触发微信支付
  async createCashOrder(uid: number, dto: any) {
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    // 会员代点单：指定了会员 → 整单挂会员名下；没指定 → 挂店主当散客（现金单原逻辑）
    let cashUserId = shop.bakerId || uid; // 默认：现金单挂店主账号下做记录（不影响任何顾客账号）
    let memberUserId: number | undefined;
    if (dto.memberUserId) {
      const m = await this.prisma.user.findUnique({ where: { id: Number(dto.memberUserId) } });
      if (!m || m.deletedAt) throw Errors.paramInvalid('该会员不存在或已注销');
      if (m.role === 2) throw Errors.paramInvalid('不能给管理员账号代下单');
      memberUserId = m.id;
      cashUserId = m.id;
    }
    const ret = await this.order.create(cashUserId, { ...dto, shopId: shop.id }, { paidByAdmin: true, memberUserId, holdUnpaid: !!dto.holdUnpaid });
    return ret;
  }

  // ---------- 用户与通知 ----------
  // 手动新增顾客档案（到店顾客建档）：无需微信，店主直接建档。
  // 昵称必填；手机号可选——填了就作为顾客主身份绑上（尾号可检索、可撞号提示）。
  async createUser(uid: number, dto: any) {
    const nickname = String(dto?.nickname || '').trim();
    if (!nickname) throw Errors.paramInvalid('请填会员昵称');
    if (nickname.length > 64) throw Errors.paramInvalid('昵称过长');
    let phoneEncrypted: string | null = null;
    let phoneHash: string | null = null;
    let phoneTail: string | null = null;
    const phone = String(dto?.phone || '').trim();
    if (!phone) {
      // 手动建档必须留手机号：手机号=会员主身份，不留号日后顾客自己微信登录会变“分身”（找不到原号）
      throw Errors.paramInvalid('请填写顾客手机号（会员主身份，日后他微信登录绑同号会自动认回）');
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) throw Errors.paramInvalid('手机号格式不正确');
    const dup = await this.prisma.user.findFirst({ where: { phoneHash: hashPhone(phone), deletedAt: null } });
    if (dup) throw Errors.paramInvalid('该手机号已是会员（尾号 ****' + phone.slice(-4) + '），请直接搜索选择，不要重复建档');
    phoneEncrypted = aesEncrypt(phone);
    phoneHash = hashPhone(phone);
    phoneTail = phone.slice(-4);
    // 虚拟 openid（人工建档，不与真实微信冲突）：manual_ + 时间戳 + 随机
    const openid = `manual_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
    const user = await this.prisma.user.create({
      data: {
        openid,
        role: 1,
        nickname,
        invitationCode: genInvitationCode(),
        status: 1,
        phoneEncrypted,
        phoneHash,
        phoneTail,
      },
    });
    return { id: user.id, nickname: user.nickname, phoneTail: user.phoneTail };
  }

  async listUsers(keyword?: string, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = { deletedAt: null, role: 1 };
    const kw = (keyword || '').trim();
    if (kw) {
      // 4 位纯数字 → 按手机尾号检索（收银台按顾客报的尾号找人，手机号=会员主身份）
      if (/^\d{4}$/.test(kw)) {
        where.phoneTail = kw;
      } else if (/^\d{5,11}$/.test(kw)) {
        where.phoneTail = kw.slice(-4);
      } else {
        where.OR = [
          { nickname: { contains: kw } },
          { invitationCode: kw },
        ];
      }
    }
    const [list, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, nickname: true, avatar: true, role: true,
          lastLoginAt: true, createdAt: true, phoneTail: true,
          phoneEncrypted: true,
          _count: { select: { orders: true } },
        },
      }),
      this.prisma.user.count({ where }),
    ]);
    return {
      list: list.map((u: any) => {
        const { phoneEncrypted, phoneHash, ...rest } = u;
        // 列表脱敏（收银台按尾号找人足够），详情页才返回明文（见 getUserDetail）
        return { ...rest, phone: phoneEncrypted ? maskPhone(this.decryptPhone(phoneEncrypted) || '') : null };
      }),
      total, page, pageSize, hasMore: page * pageSize < total,
    };
  }

  async getUserDetail(id: number) {
    const user = await this.prisma.user.findUnique({
      where: { id, deletedAt: null },
    });
    if (!user) throw Errors.paramInvalid('用户不存在');
    const paid = await this.prisma.order.aggregate({
      where: { userId: id, deletedAt: null, payTime: { not: null } },
      _sum: { paidAmount: true },
    });
    const [orderCount, addressCount] = await Promise.all([
      this.prisma.order.count({ where: { userId: id, deletedAt: null } }),
      this.prisma.address.count({ where: { userId: id } }),
    ]);
    // 后台要看明文手机号才能办事；密文/哈希/微信凭证仍不回传
    const phone = this.decryptPhone(user.phoneEncrypted);
    const safeUser: any = { ...user };
    delete safeUser.openid;
    delete safeUser.unionid;
    delete safeUser.phoneEncrypted;
    delete safeUser.phoneHash;
    return {
      ...safeUser,
      phone,
      paidAmountTotal: paid._sum.paidAmount || 0,
      orderCount,
      addressCount,
    };
  }

  async getUserOrders(userId: number, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = { userId, deletedAt: null };
    const [list, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { items: true },
      }),
      this.prisma.order.count({ where }),
    ]);
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
  }

  // 推送站内通知：userIds 为空则发给全部用户
  async pushNotification(dto: { userIds?: number[]; title: string; content?: string; type?: number; link?: string }) {
    const title = (dto.title || '').trim();
    if (!title) throw Errors.paramInvalid('通知标题不能为空');
    let ids = (dto.userIds || []).filter((n) => Number.isInteger(n) && n > 0);
    if (ids.length === 0) {
      const users = await this.prisma.user.findMany({
        where: { deletedAt: null },
        select: { id: true },
      });
      ids = users.map((u: any) => u.id);
    }
    if (ids.length === 0) return { ok: true, pushed: 0 };
    const type = dto.type ?? 5;
    await this.prisma.notification.createMany({
      data: ids.map((userId: number) => ({
        userId,
        type,
        title,
        content: dto.content ?? null,
        link: dto.link ?? null,
      })),
    });
    return { ok: true, pushed: ids.length };
  }

  /** 后台展示用：解开加密手机号；解不开就当没号 */
  private decryptPhone(encrypted?: string | null): string | null {
    if (!encrypted) return null;
    try {
      return aesDecrypt(encrypted) || null;
    } catch {
      return null;
    }
  }
}
