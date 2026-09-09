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
import { MemberService } from '../member/member.service';
import { MEMBER } from '../member/member.constants';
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
    private member: MemberService,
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
      const serveType = o.serveType == null ? (Number(o.deliveryType) === 2 ? SERVE.DELIVERY : SERVE.PACK) : Number(o.serveType);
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
    //   订单外部收款（微信/线下现金等，排除余额支付——那笔钱在充值时已算过到账，不重复计）
    //   + 充值到账（在线微信充值 + 后台充值收款，balance_log type=1）
    //   − 线下人工退款（manual_refunds：店主真金白银退出去的钱）
    // 时间边界按“钱哪天到账算哪天”，用北京时间，不依赖服务器时区。
    const todayStart = beijingStartOfDay();
    const { from: monthFrom, to: monthTo } = beijingMonthRange();
    const paidStatuses = { in: [2, 8] };
    // 排除非真到账：余额单的钱已在充值日计入；0元免单/积分兑换单 paidAmount=0 也不是到账。
    // 系统无“一单微信+余额”混付，可按单排除
    const orderPaidWhere = (from: Date, to?: Date) => ({
      payTime: { gte: from, ...(to ? { lt: to } : {}) },
      status: paidStatuses,
      payMethod: { notIn: [0, 2] },
    });
    const [daily, monthly, dailyRecharge, monthlyRecharge, dailyRefund, monthlyRefund, totalUsers, monthRows] =
      await Promise.all([
        this.prisma.order.aggregate({ where: orderPaidWhere(todayStart) as any, _sum: { paidAmount: true }, _count: true }),
        this.prisma.order.aggregate({ where: orderPaidWhere(monthFrom, monthTo) as any, _sum: { paidAmount: true }, _count: true }),
        this.prisma.balanceLog.aggregate({ where: { type: 1, createdAt: { gte: todayStart } }, _sum: { amount: true }, _count: true }),
        this.prisma.balanceLog.aggregate({ where: { type: 1, createdAt: { gte: monthFrom, lt: monthTo } }, _sum: { amount: true }, _count: true }),
        this.effectiveManualRefunds(todayStart),
        this.effectiveManualRefunds(monthFrom, monthTo),
        this.prisma.user.count({ where: { deletedAt: null, role: 1 } }),
        this.prisma.order.findMany({
          where: { payTime: { gte: monthFrom, lt: monthTo }, status: paidStatuses },
          select: { paidAmount: true, discountAmount: true },
        }),
      ]);
    const netOf = (o: any, rc: any, rf: any) =>
      (o._sum.paidAmount || 0) + (rc._sum.amount || 0) - ((rf?.amount ?? rf?._sum?.amount) || 0);
    const monthPaid = monthRows.reduce((s: number, o: any) => s + (o.paidAmount || 0), 0);
    const monthDiscount = monthRows.reduce((s: number, o: any) => s + (o.discountAmount || 0), 0);
    const monthPromoRatio = monthPaid > 0 ? monthDiscount / monthPaid : 0;
    return {
      dailyRevenue: netOf(daily, dailyRecharge, dailyRefund),
      dailyOrders: daily._count + dailyRecharge._count, // 到账笔数：外部收款订单 + 充值笔数
      monthlyRevenue: netOf(monthly, monthlyRecharge, monthlyRefund),
      monthlyOrders: monthly._count + monthlyRecharge._count,
      totalUsers,
      monthPaidAmount: monthPaid,
      monthDiscountAmount: monthDiscount,
      monthPromoRatio,
      promoWarn: 0.045,
      promoCap: 0.05,
    };
  }

  // 到账流水明细：与 statsOverview 同一口径（订单外部收款 / 充值到账 / 线下退款），供工作台点卡片逐笔对账。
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
    // 流水是“完整事件账”：收款（含当日内确认收款后又撤销的）、充值、退款全部列出，便于逐笔核对。
    // 已撤销实收单（refunded）与其对应的退款台账一进一出相抵，合计与卡片净到账仍一致。
    const [orders, recharges, refundRows] = await Promise.all([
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
      this.prisma.balanceLog.findMany({
        where: { type: 1, createdAt: { gte: from, lt: to } },
        orderBy: { createdAt: 'desc' },
        take: 300,
        select: {
          id: true, amount: true, remark: true, createdAt: true,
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
      ...recharges.map((r: any) => ({
        kind: 'recharge',
        id: r.id,
        time: r.createdAt,
        refNo: r.remark || '',
        amount: r.amount || 0,
        user: r.user?.nickname || '顾客',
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
      totals: { income: sum('order') + sum('recharge'), refund: sum('refund'), net: sum('order') + sum('recharge') - sum('refund') },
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
        progress: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!order) return null;
    const decorated = this.decorateAdminOrder(order);
    // 收银台挂单标记（先打印后收款）：有待付款 + 挂单日志时暴露给前端展示「确认收款」
    decorated._cashHold = order.status === 1 && (order.statusLogs || []).some((l: any) => l.note === 'admin-cash-hold');
    return decorated;
  }

  private decorateAdminOrder(o: any) {
    const { user, ...rest } = o;
    const fmt = (v: any) => { const m = String(v || '').match(/(\d{2}):(\d{2})/); return m ? `${m[1]}:${m[2]}` : ''; };
    const serveType = o.serveType == null ? (Number(o.deliveryType) === 2 ? SERVE.DELIVERY : SERVE.PACK) : Number(o.serveType);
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
   *  登记 = 记录金额台账 + 待取单撤销并回补库存/产能 + 回滚该单已产生的会员权益（积分/满额累计/占用券/拉新券）。
   *  金额须为订单应收全额（暂不支持部分退，避免权益按比例回滚的不一致）。 */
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
    if (paid <= 0) throw Errors.paramInvalid('该订单无已收款项，无需退款登记（0 元/积分单请走对应作废）');
    if (order.groupId) throw Errors.paramInvalid('组合单的子单请整组登记退款');
    if (![2, 8, 10].includes(order.status)) throw Errors.paramInvalid('该订单当前状态不可退款登记');
    if (amount !== paid) throw Errors.paramInvalid(`线下退款需按应收全额 ¥${(paid / 100).toFixed(2)} 登记（暂不支持部分退）`);
    const dup = await this.prisma.manualRefund.findFirst({ where: { orderId: order.id } });
    if (dup) throw Errors.paramInvalid('该订单已登记过退款，请勿重复登记');

    // 登记在前：钱已线下退是事实，先落台账；后续收尾各自幂等、失败记日志不阻断
    await this.prisma.manualRefund.create({
      data: { orderId: order.id, refNo: order.orderNo, amount, note, operatorId: uid },
    });
    await this.prisma.orderStatusLog.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: order.status, operatorType: 3, operatorId: uid, note: 'manual-refund-registered' },
    });

    // 待取撤销（status2）：置取消 + 回补库存/产能。已完成(8)/已取消(10)不动（货可能已取/取消时已回补过）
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
          logger.error({ orderId: order.id, err: e?.message || e }, 'manual-refund restore');
        }
        await this.prisma.orderStatusLog.create({
          data: { orderId: order.id, fromStatus: 2, toStatus: 10, operatorType: 3, operatorId: uid, note: 'manual-refund-cancel' },
        });
      }
    }
    // 回滚会员权益（积分/满额累计/占用券/拉新券）：该单曾触发过权益才需要，refundSettled 1→2 失败由定时任务补跑
    const benefitsTriggered =
      order.memberSettled === 1 || Number(order.pointsEarned ?? 0) > 0 || order.accumPosted === 1 || order.lotteryGranted === 1;
    if (benefitsTriggered) {
      await this.rollbackVoidedMemberBenefits(order, paid);
    } else {
      // 未触发会员权益的单（如散客现金单）：直接标记“已退款登记完成”，台账/列表据此展示
      await this.prisma.order.updateMany({
        where: { id: order.id, refundSettled: 0 },
        data: { refundSettled: 2, refundSettledAmount: paid },
      });
    }
    return { ok: true, orderId: order.id, amount };
  }

  // 撤销积分兑换单（0 元、payMethod=0）：置取消 + 回补库存（不释放产能——兑换单从不占产能）+ 退回积分
  async voidRedeemOrder(uid: number, id: number) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { items: { select: { productId: true, qty: true } } },
    });
    if (!order) throw Errors.orderNotFound();
    if (!order.redeemItemId) throw Errors.paramInvalid('只能作废积分兑换单');
    if (order.status !== 2) throw Errors.paramInvalid('只能作废已兑换、尚未完成的兑换单');
    const u = await this.prisma.order.updateMany({
      where: { id: order.id, status: order.status },
      data: { status: 10, cancelledAt: new Date() },
    });
    if (u.count !== 1) throw Errors.orderStatus();
    const items = (order.items || []).map((it: any) => ({ productId: it.productId, qty: it.qty }));
    try {
      // 兑换单建单时未占产能名额，作废只回补固定库存（releaseCap=false），否则当日名额凭空 +1
      await this.order.restoreAfterPaidRefund(order, items, false);
    } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'void-redeem-order restore');
    }
    await this.prisma.orderStatusLog.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: 10, operatorType: 3, operatorId: uid, note: 'admin-redeem-void' },
    });
    // 退回积分（误兑/客诉场景），流水可查
    if (order.pointsUsed > 0) {
      try {
        await this.member.addPoints(order.userId, order.pointsUsed, MEMBER.POINT_REFUND, order.id, '兑换单作废退回积分');
      } catch (e: any) {
        logger.error({ orderId: order.id, err: e?.message || e }, 'void-redeem-order points-return');
      }
    }
    return { ok: true };
  }

  // 撤销余额支付单（payMethod=2）：退回余额 + 回补库存产能 + 回滚会员权益
  async voidBalanceOrder(uid: number, id: number) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { items: { select: { productId: true, qty: true } } },
    });
    if (!order) throw Errors.orderNotFound();
    if (order.payMethod !== 2) throw Errors.paramInvalid('只能撤销余额支付单');
    if (order.status !== 2) throw Errors.paramInvalid('只能撤销已付款、尚未完成的余额单');
    const refund = order.paidAmount ?? order.finalAmount ?? 0;
    // 事务：撤销(状态门闩) + 退余额 + 状态日志 原子提交，杜绝「单已取消但余额没退」
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const u = await tx.order.updateMany({
        where: { id: order.id, status: order.status },
        data: { status: 10, cancelledAt: new Date() },
      });
      if (u.count !== 1) throw Errors.orderStatus(); // 并发重复撤销：抢不到就整体回滚
      if (refund > 0) {
        await this.member.addBalance(order.userId, refund, MEMBER.BALANCE_REFUND, {
          orderId: order.id, operatorId: uid, remark: '撤销余额单退款',
        }, tx);
      }
      await tx.orderStatusLog.create({
        data: { orderId: order.id, fromStatus: order.status, toStatus: 10, operatorType: 3, operatorId: uid, note: 'admin-balance-void' },
      });
    });
    // 事务外 best-effort：回补库存/产能 + 回滚会员积分（各自幂等，失败记日志不阻断）
    const items = (order.items || []).map((it: any) => ({ productId: it.productId, qty: it.qty }));
    try {
      await this.order.restoreAfterPaidRefund(order, items);
    } catch (e) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'void-balance-order restore');
    }
    if (refund > 0) {
      await this.rollbackVoidedMemberBenefits(order, refund);
    }
    return { ok: true };
  }

  /** 已付款单作废后统一回滚会员权益（积分/满额/拉新/退还本单占用的券）。
   *  幂等：refundSettled 先置 1（待回滚）再回滚后置 2，中途失败由 job.retryRefundSettles 每 3 分钟补跑收敛，
   *  与 createRefund 的权益回滚同一套状态机。余额单/会员代点现金单撤销共用。 */
  private async rollbackVoidedMemberBenefits(order: any, refund: number) {
    await this.prisma.order.updateMany({
      where: { id: order.id },
      data: { refundSettled: 1, refundSettledAmount: refund },
    });
    try {
      await this.member.onOrderRefunded(order.id, refund);
      await this.prisma.order.updateMany({
        where: { id: order.id, refundSettled: 1 },
        data: { refundSettled: 2 },
      });
    } catch (e) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'void-order member-refund will-retry');
    }
  }

  /** 组合单整组线下退款登记（含晚到已取消组 status10）：组置取消 + 逐子单撤销回补 + 子单权益回滚 + 退组券。
   *  组合单统一整组全额登记（摊派/部分权益回滚复杂，暂不支持部分退）。 */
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

    await this.prisma.manualRefund.create({
      data: { groupId: g.id, refNo: g.groupNo, amount, note, operatorId: uid },
    });
    // 组置取消（仍待交付才需要 2→10）
    const gCancelled = await this.prisma.orderGroup.updateMany({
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
            logger.error({ orderId: s.id, err: e?.message || e }, 'manual-refund group sub restore');
          }
          await this.prisma.orderStatusLog.create({
            data: { orderId: s.id, fromStatus: 2, toStatus: 10, operatorType: 3, operatorId: uid, note: 'manual-refund-cancel' },
          });
        }
      }
      // 子单权益回滚（组支付时各子单独立触发过 onOrderPaid）
      const bt = s.memberSettled === 1 || Number(s.pointsEarned ?? 0) > 0 || s.accumPosted === 1 || s.lotteryGranted === 1;
      const subPaid = s.paidAmount ?? s.finalAmount ?? 0;
      if (bt && subPaid > 0) {
        await this.rollbackVoidedMemberBenefits(s, subPaid);
      } else if (subPaid > 0) {
        await this.prisma.order.updateMany({
          where: { id: s.id, refundSettled: 0 },
          data: { refundSettled: 2, refundSettledAmount: subPaid },
        });
      }
    }
    // 退组券（券绑定组内第一子单）：未付款组取消同款逻辑，防吞券
    if (g.couponId && gCancelled.count === 1) {
      try {
        const firstSub = subs.find((s: any) => s.id);
        if (firstSub) {
          await this.prisma.userCoupon.updateMany({
            where: { id: g.couponId, userId: g.userId, status: 2, usedOrderId: firstSub.id },
            data: { status: 1, usedAt: null, usedOrderId: null },
          });
        }
      } catch (e: any) {
        logger.error({ groupId, err: e?.message || e }, 'manual-refund group coupon-restore');
      }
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
  //   直接置为已付款(payMethod=9 线下收款)，不触发微信支付/积分/会员副作用
  async createCashOrder(uid: number, dto: any) {
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    // 会员代点单：指定了会员 → 整单挂会员名下、触发会员权益；没指定 → 挂店主当散客（现金单原逻辑）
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

  // ---------- 优惠券 ----------
  async listCoupons() {    return this.prisma.coupon.findMany({ orderBy: [{ isActive: 'desc' }, { id: 'desc' }] });
  }

  // ---------- 自动发放规则（会员玩法/积分奖励统一配置） ----------
  async listGrantRules() {
    const rules = await this.prisma.grantRule.findMany({ include: { coupon: { select: { id: true, name: true, type: true, discountCents: true, discountRate: true, isActive: true, showInMember: true } } } });
    // 附上北京时间日期串（管理端回显时间窗用）；startAt/endAt 存 UTC 时刻
    return {
      list: rules.map((r: any) => ({
        ...r,
        startDate: beijingYmdOfUtc(r.startAt),
        endDate: beijingYmdOfUtc(r.endAt),
      })),
    };
  }

  async updateGrantRule(scene: string, dto: any) {
    const rule = await this.prisma.grantRule.findUnique({ where: { scene } });
    if (!rule) throw Errors.paramInvalid('发放规则不存在');
    const data: any = {};
    if (dto.isActive !== undefined) data.isActive = Number(dto.isActive) ? 1 : 0;
    if (dto.rewardType !== undefined) {
      const t = Number(dto.rewardType);
      if (![1, 2].includes(t)) throw Errors.paramInvalid('奖励类型只支持 1发券 / 2送积分');
      data.rewardType = t;
    }
    if (dto.couponId !== undefined) data.couponId = dto.couponId || null;
    // 类型切换时清理不用的字段：送积分型清券引用，发券型清积分数量
    const finalType = data.rewardType ?? rule.rewardType;
    if (finalType === 2) data.couponId = null;
    if (finalType === 1) data.pointsAmount = null;
    if (dto.pointsAmount !== undefined) data.pointsAmount = dto.pointsAmount || null;
    if (dto.customTitle !== undefined) data.customTitle = String(dto.customTitle || '').trim().slice(0, 32) || null;
    if (dto.customDesc !== undefined) data.customDesc = String(dto.customDesc || '').trim().slice(0, 200) || null;
    if (dto.sortOrder !== undefined) data.sortOrder = Math.max(0, Math.round(Number(dto.sortOrder) || 0));
    if (dto.params !== undefined) {
      // params 白名单：只收正数值型已知键，防塞超大 JSON / 未知字段进库
      const ALLOWED = ['stepCents', 'monthlyCap', 'daysBefore', 'validDays', 'centsPerPoint'];
      const src = (dto.params && typeof dto.params === 'object' && !Array.isArray(dto.params)) ? dto.params : {};
      const clean: Record<string, number> = {};
      for (const k of ALLOWED) {
        const v = Number(src[k]);
        if (src[k] != null && Number.isFinite(v) && v > 0) clean[k] = Math.round(v);
      }
      data.params = clean;
    }
    // 玩法时间窗：'YYYY-MM-DD'（北京时间），空 = 长期。存成 UTC 时刻；startAt 当天 0 点、endAt 当天 23:59:59.999
    if (dto.startDate !== undefined) {
      const v = String(dto.startDate ?? '').trim();
      data.startAt = v ? beijingDateOnlyToUtc(v, false) : null;
    }
    if (dto.endDate !== undefined) {
      const v = String(dto.endDate ?? '').trim();
      data.endAt = v ? beijingDateOnlyToUtc(v, true) : null;
    }
    if (data.startAt && data.endAt && data.startAt.getTime() > data.endAt.getTime()) {
      throw Errors.paramInvalid('开始日期不能晚于结束日期');
    }
    // 语义校验：发券型必须选启用中的券；送积分型必须有正数量
    if ((data.rewardType ?? rule.rewardType) === 1) {
      const cid = data.couponId !== undefined ? data.couponId : rule.couponId;
      if (!cid) throw Errors.paramInvalid('请选择要发放的优惠券');
      const c = await this.prisma.coupon.findUnique({ where: { id: cid } });
      if (!c) throw Errors.paramInvalid('所选优惠券不存在');
      if ((data.isActive ?? rule.isActive) === 1 && c.isActive !== 1) throw Errors.paramInvalid('所选优惠券已停用，请先在券列表启用');
    } else if ((data.rewardType ?? rule.rewardType) === 2) {
      const amt = data.pointsAmount !== undefined ? data.pointsAmount : rule.pointsAmount;
      if (!amt || Number(amt) < 1) throw Errors.paramInvalid('请设置发放的积分数量');
    }
    if ((data.isActive ?? rule.isActive) === 1 && (data.rewardType ?? rule.rewardType) === 1) {
      // 开启玩法时顺手在会员玩法卡展示（店主不需要理解两处开关的耦合）
      const cid = data.couponId !== undefined ? data.couponId : rule.couponId;
      if (cid) await this.prisma.coupon.updateMany({ where: { id: cid }, data: { showInMember: 1 } });
    }
    await this.prisma.grantRule.update({ where: { scene }, data });
    return { ok: true };
  }

  /** 优惠券模板后端语义校验（与前端表单同一套规则，防 API 直调配出倒贴/矛盾配置） */
  private assertCouponValid(dto: any) {
    const type = dto.type != null ? Number(dto.type) : null;
    if (type === 1 && (dto.thresholdCents == null || Number(dto.thresholdCents) < 1)) {
      throw Errors.paramInvalid('满减券需设置 ≥0.01 元的使用门槛');
    }
    if (type === 5 && (dto.discountRate == null || Number(dto.discountRate) <= 0 || Number(dto.discountRate) > 1)) {
      throw Errors.paramInvalid('折扣券折扣率需在 (0,1] 之间，如 0.88');
    }
    if (dto.discountCents != null && Number(dto.discountCents) < 0) throw Errors.paramInvalid('优惠金额不能为负');
    if (dto.validDays != null && Number(dto.validDays) < 1) throw Errors.paramInvalid('有效期不能少于 1 天');
    if (dto.perUserLimit != null && Number(dto.perUserLimit) < 1) throw Errors.paramInvalid('每人限领不能少于 1 张');
    if (dto.name !== undefined && !String(dto.name ?? '').trim()) throw Errors.paramInvalid('券名称不能为空');
  }

  async createCoupon(dto: any) {
    this.assertCouponValid(dto);
    return this.prisma.coupon.create({
      data: {
        name: String(dto.name).trim(),
        type: dto.type,
        thresholdCents: dto.thresholdCents ?? null,
        discountCents: dto.discountCents ?? 0,
        discountRate: dto.discountRate ?? null,
        scope: dto.scope ?? null,
        validDays: dto.validDays,
        totalQuota: dto.totalQuota ?? null,
        remaining: dto.totalQuota ?? null,
        perUserLimit: dto.perUserLimit ?? 1,
        sponsor: 1,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        showInMember: Number(dto.showInMember) ? 1 : 0,
        isActive: 1,
      },
    });
  }

  async updateCoupon(id: number, dto: any) {
    this.assertCouponValid(dto);
    const data: any = {};
    for (const k of ['name', 'type', 'thresholdCents', 'discountCents', 'discountRate', 'validDays', 'totalQuota', 'perUserLimit']) {
      if (dto[k] !== undefined) data[k] = dto[k];
    }
    if (dto.scope !== undefined) data.scope = dto.scope || null;
    if (dto.expiresAt !== undefined) data.expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (dto.totalQuota !== undefined) data.remaining = dto.totalQuota;
    if (dto.showInMember !== undefined) data.showInMember = Number(dto.showInMember) ? 1 : 0;
    await this.prisma.coupon.update({ where: { id }, data });
    return { ok: true };
  }

  async toggleCoupon(id: number) {
    const c = await this.prisma.coupon.findUnique({ where: { id } });
    if (!c) throw Errors.paramInvalid('优惠券不存在');
    await this.prisma.coupon.update({ where: { id }, data: { isActive: c.isActive ? 0 : 1 } });
    return { ok: true };
  }

  /** 只切「展示在会员玩法」开关（原子翻转，不触碰券其它字段） */
  async toggleShowInMember(id: number) {
    const c = await this.prisma.coupon.findUnique({ where: { id } });
    if (!c) throw Errors.paramInvalid('优惠券不存在');
    await this.prisma.coupon.update({ where: { id }, data: { showInMember: c.showInMember ? 0 : 1 } });
    return { ok: true, showInMember: c.showInMember ? 0 : 1 };
  }

  // 删除券模板：仅当从未被领取/使用/被充值档位引用时允许硬删，否则提示停用。
  // 已发券(user_coupons)、订单/订单组用券、充值档位赠券、充值单快照都引用模板 id——
  // 模板没了，历史券的展示/核销/退款回滚会断链。
  async deleteCoupon(id: number) {
    const c = await this.prisma.coupon.findUnique({ where: { id } });
    if (!c) throw Errors.paramInvalid('优惠券不存在');
    const [issued, orderUsed, groupUsed, tierRef, rechargeRef, ruleRef, prizeRef] = await Promise.all([
      this.prisma.userCoupon.count({ where: { couponId: id } }),
      this.prisma.order.count({ where: { couponId: id } }),
      this.prisma.orderGroup.count({ where: { couponId: id } }),
      this.prisma.rechargeTier.count({ where: { couponId: id } }),
      this.prisma.rechargeOrder.count({ where: { couponId: id } }),
      this.prisma.grantRule.count({ where: { couponId: id } }),
      this.prisma.lotteryPrize.count({ where: { couponId: id } }),
    ]);
    if (issued || orderUsed || groupUsed || tierRef || rechargeRef || ruleRef || prizeRef) {
      throw Errors.paramInvalid(
        (ruleRef || prizeRef) && !issued && !orderUsed && !groupUsed && !tierRef && !rechargeRef
          ? '该券被「发放规则」或「抽奖奖品」引用（满额送券/老带新/生日礼/奖池等），请先在对应玩法里换选其它券，或直接停用该券'
          : '该券已被领取或用过（含已发券/用券订单/充值档位赠券），删除会让历史账目断链，请改用“停用”（停用后不再发放，已发券照常可用）'
      );
    }
    await this.prisma.coupon.delete({ where: { id } });
    return { ok: true };
  }

  async issueCoupon(couponId: number, userIds: number[]) {
    const ids = [...new Set((userIds || []).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 20);
    if (!ids.length) throw Errors.paramInvalid('请填写要发放的用户 ID');
    const coupon = await this.prisma.coupon.findUnique({ where: { id: couponId } });
    if (!coupon || !coupon.isActive) throw Errors.paramInvalid('优惠券不存在或已停用');
    const now = new Date();
    if (coupon.expiresAt && coupon.expiresAt < now) throw Errors.paramInvalid('该券模板已过期');
    const validToByDays = new Date(now.getTime() + (coupon.validDays || 30) * 86400000);
    const validTo = coupon.expiresAt && coupon.expiresAt < validToByDays ? coupon.expiresAt : validToByDays;
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true },
    });
    const found = new Set(users.map((u: any) => u.id));
    const issued: number[] = [];
    const skipped: { userId: number; reason: string }[] = [];
    for (const uid of ids) {
      if (!found.has(uid)) {
        skipped.push({ userId: uid, reason: '用户不存在' });
        continue;
      }
      const held = await this.prisma.userCoupon.count({
        where: { userId: uid, couponId, status: { not: 4 } },
      });
      if (coupon.perUserLimit && held >= coupon.perUserLimit) {
        skipped.push({ userId: uid, reason: '已达每人限领' });
        continue;
      }
      if (coupon.remaining != null) {
        const r = await this.prisma.coupon.updateMany({
          where: { id: couponId, remaining: { gt: 0 } },
          data: { remaining: { decrement: 1 } },
        });
        if (r.count !== 1) {
          skipped.push({ userId: uid, reason: '发放总量已用完' });
          continue;
        }
      }
      const uc = await this.prisma.userCoupon.create({
        data: { userId: uid, couponId, status: 1, validFrom: now, validTo },
      });
      // 手动发券也落发放账本（source=manual；无自动退，仅用于追溯/对账）
      try {
        await this.prisma.grantLog.create({
          data: {
            source: 'manual', userId: uid, orderId: null, rechargeId: null, eventKey: null,
            rewardType: 1, couponId, userCouponId: uc.id, remark: '后台手动发券',
          },
        });
      } catch {}
      try {
        await this.prisma.notification.create({
          data: {
            userId: uid,
            type: 5,
            title: '收到一张优惠券',
            content: `「${coupon.name}」已放入卡包`,
            link: '/pages/coupons/coupons',
            relatedId: uc.id,
          },
        });
      } catch {}
      issued.push(uid);
    }
    return { ok: true, issued: issued.length, skipped };
  }

  // ---------- 抽奖 ----------
  async getLotteryConfig() {
    let cfg = await this.prisma.lotteryConfig.findFirst();
    if (!cfg) {
      cfg = await this.prisma.lotteryConfig.create({
        data: { enabled: 0, drawCostType: 0, drawCostPoints: 100, chancesOnRegister: 1, chancesPerOrder: 1 },
      });
    }
    return cfg;
  }

  async updateLotteryConfig(dto: any) {
    let cfg = await this.prisma.lotteryConfig.findFirst();
    if (!cfg) {
      cfg = await this.prisma.lotteryConfig.create({ data: { enabled: 0 } });
    }
    const data: any = {};
    for (const k of ['enabled', 'drawCostType', 'drawCostPoints', 'chancesOnRegister', 'chancesPerOrder']) {
      if (dto[k] !== undefined) data[k] = Number(dto[k]);
    }
    // 后端语义校验：防 API 直调配出负数消耗（decrement(-n)=加积分）等倒贴配置
    if (data.drawCostType === 1 && (data.drawCostPoints == null || data.drawCostPoints < 1)) {
      throw Errors.paramInvalid('积分抽奖单次消耗须为 ≥1 的整数');
    }
    if (data.chancesOnRegister != null && data.chancesOnRegister < 0) throw Errors.paramInvalid('注册赠送抽奖次数不能为负');
    if (data.chancesPerOrder != null && data.chancesPerOrder < 0) throw Errors.paramInvalid('每单赠送抽奖次数不能为负');
    await this.prisma.lotteryConfig.update({ where: { id: cfg.id }, data });
    return { ok: true };
  }

  async listLotteryPrizes() {
    const list = await this.prisma.lotteryPrize.findMany({
      include: { coupon: { select: { id: true, name: true, type: true, isActive: true, thresholdCents: true, discountCents: true, discountRate: true } } },
      orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
    });
    // 券奖品附展示字段：券名/停用标红（抽奖不会发出该券，提醒店主停用奖品或换券）
    return list.map((p: any) => ({
      ...p,
      coupon: p.coupon ?? null,
      couponInactive: p.type === 0 && (!p.coupon || p.coupon.isActive !== 1),
    }));
  }

  /** 券奖品校验：couponId 必填且券存在（停用券也允许保留，但抽奖不入池 + 管理端标红） */
  private async assertPrizeCoupon(dto: any, prevCouponId: number | null) {
    const cid = dto.couponId !== undefined ? dto.couponId : prevCouponId;
    if ((dto.type ?? 0) === 1) return;
    if (!cid) throw Errors.paramInvalid('券奖品需选择要发放的优惠券');
    const c = await this.prisma.coupon.findUnique({ where: { id: cid } });
    if (!c) throw Errors.paramInvalid('所选优惠券不存在');
  }

  /** 校验“启用奖品中奖概率合计 ≤100”（后端兜底：前端已按百分比心智限 ≤100） */
  private async assertPrizeWeightTotal(id: number | null, newWeight: number, enabled: boolean) {
    if (!enabled || !Number.isFinite(Number(newWeight))) return;
    const others = await this.prisma.lotteryPrize.findMany({
      where: { enabled: 1, ...(id != null ? { id: { not: id } } : {}) },
      select: { weight: true },
    });
    const total = others.reduce((s: number, p: any) => s + (Number(p.weight) || 0), 0) + Number(newWeight);
    if (total > 100) throw Errors.paramInvalid(`启用奖品概率合计不能超过 100%（含本奖品共 ${total}%）`);
  }

  async createLotteryPrize(dto: any) {
    await this.assertPrizeWeightTotal(null, dto.weight ?? 10, (dto.enabled ?? 1) === 1);
    await this.assertPrizeCoupon(dto, null);
    return this.prisma.lotteryPrize.create({
      data: {
        name: dto.name,
        type: dto.type ?? 0,
        couponId: dto.type === 1 ? null : (dto.couponId ?? null),
        pointsAmount: dto.type === 1 ? (dto.pointsAmount ?? null) : null,
        weight: dto.weight ?? 10,
        enabled: dto.enabled ?? 1,
        sortOrder: dto.sortOrder ?? 0,
      },
    });
  }

  async updateLotteryPrize(id: number, dto: any) {
    const prev = await this.prisma.lotteryPrize.findUnique({ where: { id } });
    if (!prev) throw Errors.paramInvalid('奖品不存在');
    await this.assertPrizeWeightTotal(
      id,
      dto.weight != null ? Number(dto.weight) : Number(prev.weight || 0),
      dto.enabled !== undefined ? Number(dto.enabled) === 1 : prev.enabled === 1,
    );
    const newType = dto.type !== undefined ? Number(dto.type) : prev.type;
    await this.assertPrizeCoupon(dto, prev.couponId);
    const data: any = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.type !== undefined) data.type = newType;
    if (newType === 1) {
      data.couponId = null;
      if (dto.pointsAmount !== undefined) data.pointsAmount = dto.pointsAmount ?? null;
    } else {
      data.pointsAmount = null;
      if (dto.couponId !== undefined) data.couponId = dto.couponId ?? null;
    }
    if (dto.weight !== undefined) data.weight = dto.weight;
    if (dto.enabled !== undefined) data.enabled = dto.enabled;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    await this.prisma.lotteryPrize.update({ where: { id }, data });
    return { ok: true };
  }

  async toggleLotteryPrize(id: number) {
    const p = await this.prisma.lotteryPrize.findUnique({ where: { id } });
    if (!p) throw Errors.paramInvalid('奖品不存在');
    await this.prisma.lotteryPrize.update({ where: { id }, data: { enabled: p.enabled ? 0 : 1 } });
    return { ok: true };
  }

  async deleteLotteryPrize(id: number) {
    await this.prisma.lotteryPrize.delete({ where: { id } });
    return { ok: true };
  }

  // ---------- 用户与通知 ----------
  // —— 充值档位配置（后台可编辑：金额/赠券/张数/开关）——
  async listRechargeTiers() {
    const tiers = await this.prisma.rechargeTier.findMany({ orderBy: [{ sortOrder: 'asc' }, { amount: 'asc' }] });
    const couponIds = [...new Set(tiers.map((t: any) => t.couponId).filter(Boolean))];
    const coupons = couponIds.length
      ? await this.prisma.coupon.findMany({ where: { id: { in: couponIds } }, select: { id: true, name: true } })
      : [];
    const nameById = new Map(coupons.map((c: any) => [c.id, c.name]));
    return tiers.map((t: any) => ({
      id: t.id, amount: t.amount, couponId: t.couponId, giftCount: t.giftCount,
      sortOrder: t.sortOrder, isActive: t.isActive,
      giftName: t.couponId ? (nameById.get(t.couponId) || '') : '',
    }));
  }

  async saveRechargeTier(uid: number, dto: any) {
    const amount = Math.floor(Number(dto.amount));
    if (!Number.isFinite(amount) || amount <= 0 || amount % 100 !== 0) throw Errors.paramInvalid('充值金额需为整元且 >0');
    const giftCount = dto.giftCount == null ? 1 : Math.max(0, Math.floor(Number(dto.giftCount)));
    const data: any = {
      amount,
      couponId: dto.couponId ? Math.floor(Number(dto.couponId)) : null,
      giftCount,
      sortOrder: Number(dto.sortOrder) || 0,
      isActive: dto.isActive == null ? 1 : (dto.isActive ? 1 : 0),
    };
    if (dto.id) {
      const id = Math.floor(Number(dto.id));
      const old = await this.prisma.rechargeTier.findUnique({ where: { id } });
      if (!old) throw Errors.paramInvalid('充值档不存在');
      // 编辑表单只回传金额/赠券，未传字段保留原值（排序/开关），避免编辑即重置
      if (dto.sortOrder == null) data.sortOrder = old.sortOrder;
      if (dto.isActive == null) data.isActive = old.isActive;
      await this.prisma.rechargeTier.update({ where: { id }, data });
      return { ok: true };
    }
    const t = await this.prisma.rechargeTier.create({ data });
    return { id: t.id };
  }

  /** 只切启用/停用，不触碰其余字段（编辑保存与启停解耦，见 Recharge 页 toggle） */
  async toggleRechargeTier(id: number) {
    const t = await this.prisma.rechargeTier.findUnique({ where: { id } });
    if (!t) throw Errors.paramInvalid('充值档不存在');
    await this.prisma.rechargeTier.update({ where: { id }, data: { isActive: t.isActive ? 0 : 1 } });
    return { ok: true };
  }

  async deleteRechargeTier(id: number) {    const used = await this.prisma.rechargeOrder.count({ where: { tierId: id } });
    if (used > 0) {
      // 已有充值单引用：停用而非删除，保留历史可查
      await this.prisma.rechargeTier.update({ where: { id }, data: { isActive: 0 } });
      return { ok: true, disabled: true };
    }
    await this.prisma.rechargeTier.delete({ where: { id } });
    return { ok: true };
  }

  // —— 充值记录（用户详情/客诉排查）——
  // —— 积分商城条目 ——
  async listRedeemItems() {
    const items = await this.prisma.redeemItem.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }] });
    if (!items.length) return [];
    const pids = [...new Set(items.map((i: any) => i.productId))];
    const prods = await this.prisma.product.findMany({ where: { id: { in: pids } }, select: { id: true, name: true, mainImages: true } });
    const nameById = new Map(prods.map((p: any) => [p.id, p.name]));
    const imgById = new Map(prods.map((p: any) => [p.id, Array.isArray(p.mainImages) ? p.mainImages[0] : '']));
    return items.map((it: any) => ({
      id: it.id, productId: it.productId, specName: it.specName, pointsCost: it.pointsCost,
      sortOrder: it.sortOrder, isActive: it.isActive,
      productName: nameById.get(it.productId) || '(商品已删)',
      image: imgById.get(it.productId) || '',
    }));
  }

  async saveRedeemItem(dto: any) {
    const pointsCost = Math.floor(Number(dto.pointsCost));
    if (!Number.isFinite(pointsCost) || pointsCost <= 0) throw Errors.paramInvalid('积分需为正整数');
    const productId = Math.floor(Number(dto.productId));
    const p = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { categoryRel: { select: { preorder: true } } },
    });
    if (!p) throw Errors.paramInvalid('商品不存在');
    if (p.contactOnly === 1) throw Errors.paramInvalid('定制款不支持积分兑换');
    if (p.categoryRel?.preorder === 1) throw Errors.paramInvalid('需预约商品不支持积分兑换（兑换是到店即取）');
    // 校验规格属于该商品
    const specName = dto.specName ? String(dto.specName) : null;
    if (specName && p.specType === 2 && p.specConfig) {
      const ok = (p.specConfig as Array<{ name?: string; price?: number; desc?: string }>).some((s) => s.name === specName);
      if (!ok) throw Errors.paramInvalid('该商品没有此规格');
    }
    const data: any = {
      shopId: p.shopId,
      productId,
      specName,
      pointsCost,
      sortOrder: Number(dto.sortOrder) || 0,
      isActive: dto.isActive == null ? 1 : (dto.isActive ? 1 : 0),
    };
    if (dto.id) {
      const id = Math.floor(Number(dto.id));
      const old = await this.prisma.redeemItem.findUnique({ where: { id } });
      if (!old) throw Errors.paramInvalid('兑换项不存在');
      // 编辑表单只回传商品/积分，未传字段保留原值（排序/开关），避免编辑即重置
      if (dto.sortOrder == null) data.sortOrder = old.sortOrder;
      if (dto.isActive == null) data.isActive = old.isActive;
      await this.prisma.redeemItem.update({ where: { id }, data });
      return { ok: true };
    }
    const it = await this.prisma.redeemItem.create({ data });
    return { id: it.id };
  }

  /** 只切上/下架，不触碰其余字段（编辑保存与启停解耦，见 Redeem 页 toggle） */
  async toggleRedeemItem(id: number) {
    const it = await this.prisma.redeemItem.findUnique({ where: { id } });
    if (!it) throw Errors.paramInvalid('兑换项不存在');
    await this.prisma.redeemItem.update({ where: { id }, data: { isActive: it.isActive ? 0 : 1 } });
    return { ok: true };
  }

  async deleteRedeemItem(id: number) {
    await this.prisma.redeemItem.delete({ where: { id } });
    return { ok: true };
  }

  // 兑换记录：redeem 单（redeemItemId 非空）订单，可看取货码/状态
  async listRedeemOrders(status?: number, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 50);
    const where: any = { redeemItemId: { not: null }, deletedAt: null };
    if (status) where.status = status;
    const [list, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { items: { select: { productSnapshot: true, specName: true } }, user: { select: { id: true, nickname: true } } },
      }),
      this.prisma.order.count({ where }),
    ]);
    return {
      list: list.map((o: any) => ({
        id: o.id, orderNo: o.orderNo, status: o.status, pickupCode: o.pickupCode,
        pointsUsed: o.pointsUsed, createdAt: o.createdAt,
        nickname: o.user?.nickname || '顾客', userId: o.user?.id,
        name: o.items?.[0]?.productSnapshot?.name || '', specName: o.items?.[0]?.specName || null,
      })),
      total, page, pageSize, hasMore: page * pageSize < total,
    };
  }

  async listRecharges(userId: number, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 50);
    const where = { userId };
    const [list, total] = await Promise.all([
      this.prisma.rechargeOrder.findMany({ where, orderBy: { id: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.rechargeOrder.count({ where }),
    ]);
    return {
      list: list.map((r: any) => ({ id: r.id, rechargeNo: r.rechargeNo, amount: r.amount, status: r.status, payTime: r.payTime, createdAt: r.createdAt })),
      total, page, pageSize, hasMore: page * pageSize < total,
    };
  }

  // 手动新增会员（到店顾客办会员）：无需微信，店主直接建档。
  // 昵称必填；手机号可选——填了就作为会员主身份绑上（尾号可检索、可撞号提示），并触发注册礼。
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
    // 触发注册礼（欢迎积分/抽奖次数），与小程序自助注册一致
    try {
      await this.member.onRegister(user.id);
    } catch (e: any) {
      logger.error({ userId: user.id, err: e?.message || e }, 'admin-create-user onRegister-failed');
    }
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
          points: true, balance: true, birthday: true, paidAmountAccum: true,
          invitedBy: true, lastLoginAt: true, createdAt: true, phoneTail: true,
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
    const [paid, inviter] = await Promise.all([
      this.prisma.order.aggregate({
        where: { userId: id, deletedAt: null, payTime: { not: null } },
        _sum: { paidAmount: true },
      }),
      user.invitedBy
        ? this.prisma.user.findUnique({
            where: { id: user.invitedBy },
            select: { id: true, nickname: true },
          })
        : Promise.resolve(null),
    ]);
    const [orderCount, couponCount, addressCount] = await Promise.all([
      this.prisma.order.count({ where: { userId: id, deletedAt: null } }),
      this.prisma.userCoupon.count({ where: { userId: id } }),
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
      inviter,
      paidAmountTotal: paid._sum.paidAmount || 0,
      orderCount,
      couponCount,
      addressCount,
    };
  }

  async getUserPoints(userId: number, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const [list, total] = await Promise.all([
      this.prisma.pointLog.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.pointLog.count({ where: { userId } }),
    ]);
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
  }

  // 后台给用户充值余额（纯记录，不涉及微信支付）
  async rechargeBalance(operatorId: number, userId: number, amount: number, note?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId, deletedAt: null } });
    if (!user) throw Errors.paramInvalid('用户不存在');
    if (!Number.isInteger(amount) || amount <= 0) throw Errors.paramInvalid('充值金额需为正整数（分）');
    await this.member.addBalance(userId, amount, MEMBER.BALANCE_RECHARGE, {
      operatorId, remark: note || '后台充值',
    });
    const after = await this.prisma.user.findUnique({ where: { id: userId }, select: { balance: true } });
    return { ok: true, balance: after?.balance ?? 0 };
  }

  // 后台手动调整余额（正加负减，必填原因）：充错扣回 / 线下提现 / 补偿等
  async adjustBalance(operatorId: number, userId: number, amount: number, note?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId, deletedAt: null } });
    if (!user) throw Errors.paramInvalid('用户不存在');
    if (!Number.isInteger(amount) || amount === 0) throw Errors.paramInvalid('调整金额需为非零整数（分）');
    const remark = (note || '').trim();
    if (!remark) throw Errors.paramInvalid('请填写调整原因');
    if (amount > 0) {
      await this.member.addBalance(userId, amount, MEMBER.BALANCE_ADJUST, { operatorId, remark });
    } else {
      // 扣减：先给清晰提示，deductBalance 内部原子 gte 守卫防并发扣成负数
      if ((user.balance ?? 0) < -amount) throw Errors.paramInvalid('扣减金额超过用户当前余额');
      await this.member.deductBalance(userId, -amount, MEMBER.BALANCE_ADJUST, { operatorId, remark });
    }
    const after2 = await this.prisma.user.findUnique({ where: { id: userId }, select: { balance: true } });
    return { ok: true, balance: after2?.balance ?? 0 };
  }

  async getUserBalanceLogs(userId: number, page = 1, pageSize = 20) {
    const r = await this.member.listBalanceLogs(userId, page, pageSize);
    return { ...r, hasMore: r.page * r.pageSize < r.total };
  }

  async getUserCoupons(userId: number) {
    return this.prisma.userCoupon.findMany({
      where: { userId },
      orderBy: { id: 'desc' },
      take: 200,
      include: { coupon: true },
    });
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
