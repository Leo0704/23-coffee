import { Injectable } from '@nestjs/common';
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
import { beijingMonthRange, beijingStartOfDay, beijingYmd } from '../../common/utils/beijing-time';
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
    const shop = await (this.prisma as any).shop.findFirst({ where: { status: 1 } });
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
      (this.prisma as any).order.aggregate({ where: doingWhere, _count: true, _sum: { finalAmount: true } }),
      (this.prisma as any).order.findMany({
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
    const cats = await (this.prisma as any).category.findMany({ where: { preorder: 1 }, select: { id: true } });
    const catIds = cats.map((c: any) => c.id);
    if (!catIds.length) return { count: 0, list: [] };
    const list = await (this.prisma as any).order.findMany({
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
    // 统计 = 算钱的账，口径：按“付款日”（钱哪天到账算哪天，与微信对账单一致）。
    // 所以用 payTime 过滤，且今日边界用北京时间，不依赖服务器时区。
    const todayStart = beijingStartOfDay();
    const { from: monthFrom, to: monthTo } = beijingMonthRange();
    const paidStatuses = { in: [2, 8] };
    const [daily, monthly, totalUsers, monthRows] = await Promise.all([
      (this.prisma as any).order.aggregate({ where: { payTime: { gte: todayStart }, status: paidStatuses }, _sum: { paidAmount: true }, _count: true }),
      (this.prisma as any).order.aggregate({ where: { payTime: { gte: monthFrom, lt: monthTo }, status: paidStatuses }, _sum: { paidAmount: true }, _count: true }),
      (this.prisma as any).user.count({ where: { deletedAt: null, role: 1 } }),
      (this.prisma as any).order.findMany({
        where: { payTime: { gte: monthFrom, lt: monthTo }, status: paidStatuses },
        select: { paidAmount: true, discountAmount: true },
      }),
    ]);
    const monthPaid = monthRows.reduce((s: number, o: any) => s + (o.paidAmount || 0), 0);
    const monthDiscount = monthRows.reduce((s: number, o: any) => s + (o.discountAmount || 0), 0);
    const monthPromoRatio = monthPaid > 0 ? monthDiscount / monthPaid : 0;
    return {
      dailyRevenue: daily._sum.paidAmount || 0,
      dailyOrders: daily._count,
      monthlyRevenue: monthly._sum.paidAmount || 0,
      monthlyOrders: monthly._count,
      totalUsers,
      monthPaidAmount: monthPaid,
      monthDiscountAmount: monthDiscount,
      monthPromoRatio,
      promoWarn: 0.045,
      promoCap: 0.05,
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
      (this.prisma as any).order.findMany({
        where: { payTime: { gte: from, lt: to }, status: paidStatuses },
        select: { items: { select: { productId: true, qty: true, subtotal: true, productSnapshot: true } } },
      }),
      (this.prisma as any).product.findMany({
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
          const snap = it.productSnapshot;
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
    const shop = await (this.prisma as any).shop.findFirst({ where: { status: 1 } });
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
    const shop = await (this.prisma as any).shop.findFirst({ where: { status: 1 } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    const data: any = { ...dto };
    if (dto.pickupStart !== undefined) data.pickupStart = parseHHmm(dto.pickupStart, '开门时间');
    if (dto.pickupEnd !== undefined) data.pickupEnd = parseHHmm(dto.pickupEnd, '打烊时间');
    if (data.pickupStart && data.pickupEnd) {
      const a = minutesOf(dto.pickupStart);
      const b = minutesOf(dto.pickupEnd);
      // 支持跨天营业：打烊早于开门 = 次日打烊（如开06:00 打烊02:00 → 次日凌晨2点）。
      // 仅拒绝“同一时刻”这种无意义配置；若打烊=开门+整天也拦（24h+ 视为误填）
      const dur = (b - a + 1440) % 1440; // 营业时长（分钟），跨天自动 +24h
      if (dur === 0) throw Errors.paramInvalid('开门与打烊不能是同一时刻');
      if (dur > 23 * 60) throw Errors.paramInvalid('营业时长不能超过 23 小时');
    }
    delete data.pickupSlots;
    delete data.qqMapKey;
    delete data.qqMapReferer;
    await this.shop.update(userId, shop.id, data);
    return { ok: true };
  }

  // ---------- 产品 ----------
  async listProducts() {
    const shop = await (this.prisma as any).shop.findFirst({ where: { status: 1 } });
    if (!shop) return [];
    const list = await this.product.adminList(shop.id);
    if (!list.length) return list;
    // 配方数：product_materials 与 products 无 Prisma 关系声明，无法 include._count，单独 groupBy 再合并
    const rows = await (this.prisma as any).productMaterial.groupBy({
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
    const shop = await (this.prisma as any).shop.findFirst({ where: { status: 1 } });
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
      (this.prisma as any).order.findMany({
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
      (this.prisma as any).order.count({ where }),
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
    const order = await (this.prisma as any).order.findUnique({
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
    return this.decorateAdminOrder(order);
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

  // 撤销现金单：店员误下单/顾客反悔，把已收款的到店现金单作废并回补库存。
  // 仅限 payMethod=9（到店现金）且尚未完成（2~7）的单；钱本就没进微信，不需走退款。
  async voidCashOrder(uid: number, id: number) {
    const order = await (this.prisma as any).order.findUnique({
      where: { id },
      include: { items: { select: { productId: true, qty: true } } },
    });
    if (!order) throw Errors.orderNotFound();
    if (order.payMethod !== 9) throw Errors.paramInvalid('只能撤销到店现金单');
    if (order.status !== 2) {
      throw Errors.paramInvalid('只能撤销已付款、尚未完成的现金单');
    }
    // 条件置为已取消：只有仍处于原状态才成功，防并发重复撤销/重复回补
    const u = await (this.prisma as any).order.updateMany({
      where: { id: order.id, status: order.status },
      data: { status: 10, cancelledAt: new Date() },
    });
    if (u.count !== 1) throw Errors.orderStatus();
    const items = (order.items || []).map((it: any) => ({ productId: it.productId, qty: it.qty }));
    // 回补库存 + 预定类产能（与已付款退款同一套逻辑）
    try {
      await this.order.restoreAfterPaidRefund(order, items);
    } catch (e) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'void-cash-order restore');
    }
    await (this.prisma as any).orderStatusLog.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: 10, operatorType: 3, operatorId: uid, note: 'admin-cash-void' },
    });
    return { ok: true };
  }

  // 撤销积分兑换单（0 元、payMethod=0）：置取消 + 回补库存/产能 + 退回积分
  async voidRedeemOrder(uid: number, id: number) {
    const order = await (this.prisma as any).order.findUnique({
      where: { id },
      include: { items: { select: { productId: true, qty: true } } },
    });
    if (!order) throw Errors.orderNotFound();
    if (!order.redeemItemId) throw Errors.paramInvalid('只能作废积分兑换单');
    if (order.status !== 2) throw Errors.paramInvalid('只能作废已兑换、尚未完成的兑换单');
    const u = await (this.prisma as any).order.updateMany({
      where: { id: order.id, status: order.status },
      data: { status: 10, cancelledAt: new Date() },
    });
    if (u.count !== 1) throw Errors.orderStatus();
    const items = (order.items || []).map((it: any) => ({ productId: it.productId, qty: it.qty }));
    try {
      await this.order.restoreAfterPaidRefund(order, items);
    } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'void-redeem-order restore');
    }
    await (this.prisma as any).orderStatusLog.create({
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
    const order = await (this.prisma as any).order.findUnique({
      where: { id },
      include: { items: { select: { productId: true, qty: true } } },
    });
    if (!order) throw Errors.orderNotFound();
    if (order.payMethod !== 2) throw Errors.paramInvalid('只能撤销余额支付单');
    if (order.status !== 2) throw Errors.paramInvalid('只能撤销已付款、尚未完成的余额单');
    const refund = order.paidAmount ?? order.finalAmount ?? 0;
    // 事务：撤销(状态门闩) + 退余额 + 状态日志 原子提交，杜绝「单已取消但余额没退」
    await (this.prisma as any).$transaction(async (tx: any) => {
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
      // 同 createRefund：置待回滚(1) → 回滚 → 置 2；中途失败由 retryRefundSettles 补跑
      await (this.prisma as any).order.updateMany({
        where: { id: order.id },
        data: { refundSettled: 1, refundSettledAmount: refund },
      });
      try {
        await this.member.onOrderRefunded(order.id, refund);
        await (this.prisma as any).order.updateMany({
          where: { id: order.id, refundSettled: 1 },
          data: { refundSettled: 2 },
        });
      } catch (e) {
        logger.error({ orderId: order.id, err: e?.message || e }, 'void-balance-order member-refund will-retry');
      }
    }
    return { ok: true };
  }

  // 管理员替到店顾客下单（现金/扫码已收，只留记录）：
  // - 顾客到店不通过小程序下单，店员在后台建单并标记已收款
  // - 复用下单全部校验（商品上架/库存/产能/时段），但走 paidByAdmin：
  //   直接置为已付款(payMethod=9 线下收款)，不触发微信支付/积分/会员副作用
  async createCashOrder(uid: number, dto: any) {
    const shop = await (this.prisma as any).shop.findFirst({ where: { status: 1 } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    // 会员代点单：指定了会员 → 整单挂会员名下、触发会员权益；没指定 → 挂店主当散客（现金单原逻辑）
    let cashUserId = shop.bakerId || uid; // 默认：现金单挂店主账号下做记录（不影响任何顾客账号）
    let memberUserId: number | undefined;
    if (dto.memberUserId) {
      const m = await (this.prisma as any).user.findUnique({ where: { id: Number(dto.memberUserId) } });
      if (!m || m.deletedAt) throw Errors.paramInvalid('该会员不存在或已注销');
      if (m.role === 2) throw Errors.paramInvalid('不能给管理员账号代下单');
      memberUserId = m.id;
      cashUserId = m.id;
    }
    const ret = await this.order.create(cashUserId, { ...dto, shopId: shop.id }, { paidByAdmin: true, memberUserId });
    return ret;
  }

  // ---------- 优惠券 ----------
  async listCoupons() {    return (this.prisma as any).coupon.findMany({ orderBy: [{ isActive: 'desc' }, { id: 'desc' }] });
  }

  async createCoupon(dto: any) {
    return (this.prisma as any).coupon.create({
      data: {
        name: dto.name,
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
        isActive: 1,
      },
    });
  }

  async updateCoupon(id: number, dto: any) {
    const data: any = {};
    for (const k of ['name', 'type', 'thresholdCents', 'discountCents', 'discountRate', 'validDays', 'totalQuota', 'perUserLimit']) {
      if (dto[k] !== undefined) data[k] = dto[k];
    }
    if (dto.scope !== undefined) data.scope = dto.scope || null;
    if (dto.expiresAt !== undefined) data.expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (dto.totalQuota !== undefined) data.remaining = dto.totalQuota;
    await (this.prisma as any).coupon.update({ where: { id }, data });
    return { ok: true };
  }

  async toggleCoupon(id: number) {
    const c = await (this.prisma as any).coupon.findUnique({ where: { id } });
    if (!c) throw Errors.paramInvalid('优惠券不存在');
    await (this.prisma as any).coupon.update({ where: { id }, data: { isActive: c.isActive ? 0 : 1 } });
    return { ok: true };
  }

  async issueCoupon(couponId: number, userIds: number[]) {
    const ids = [...new Set((userIds || []).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 20);
    if (!ids.length) throw Errors.paramInvalid('请填写要发放的用户 ID');
    const coupon = await (this.prisma as any).coupon.findUnique({ where: { id: couponId } });
    if (!coupon || !coupon.isActive) throw Errors.paramInvalid('优惠券不存在或已停用');
    const now = new Date();
    if (coupon.expiresAt && coupon.expiresAt < now) throw Errors.paramInvalid('该券模板已过期');
    const validToByDays = new Date(now.getTime() + (coupon.validDays || 30) * 86400000);
    const validTo = coupon.expiresAt && coupon.expiresAt < validToByDays ? coupon.expiresAt : validToByDays;
    const users = await (this.prisma as any).user.findMany({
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
      const held = await (this.prisma as any).userCoupon.count({
        where: { userId: uid, couponId, status: { not: 4 } },
      });
      if (coupon.perUserLimit && held >= coupon.perUserLimit) {
        skipped.push({ userId: uid, reason: '已达每人限领' });
        continue;
      }
      if (coupon.remaining != null) {
        const r = await (this.prisma as any).coupon.updateMany({
          where: { id: couponId, remaining: { gt: 0 } },
          data: { remaining: { decrement: 1 } },
        });
        if (r.count !== 1) {
          skipped.push({ userId: uid, reason: '发放总量已用完' });
          continue;
        }
      }
      const uc = await (this.prisma as any).userCoupon.create({
        data: { userId: uid, couponId, status: 1, validFrom: now, validTo },
      });
      try {
        await (this.prisma as any).notification.create({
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
    let cfg = await (this.prisma as any).lotteryConfig.findFirst();
    if (!cfg) {
      cfg = await (this.prisma as any).lotteryConfig.create({
        data: { enabled: 0, drawCostType: 0, drawCostPoints: 100, chancesOnRegister: 1, chancesPerOrder: 1 },
      });
    }
    return cfg;
  }

  async updateLotteryConfig(dto: any) {
    let cfg = await (this.prisma as any).lotteryConfig.findFirst();
    if (!cfg) {
      cfg = await (this.prisma as any).lotteryConfig.create({ data: { enabled: 0 } });
    }
    const data: any = {};
    for (const k of ['enabled', 'drawCostType', 'drawCostPoints', 'chancesOnRegister', 'chancesPerOrder']) {
      if (dto[k] !== undefined) data[k] = Number(dto[k]);
    }
    await (this.prisma as any).lotteryConfig.update({ where: { id: cfg.id }, data });
    return { ok: true };
  }

  async listLotteryPrizes() {
    return (this.prisma as any).lotteryPrize.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }] });
  }

  async createLotteryPrize(dto: any) {
    return (this.prisma as any).lotteryPrize.create({
      data: {
        name: dto.name,
        type: dto.type ?? 0,
        couponName: dto.couponName ?? null,
        couponType: dto.couponType ?? null,
        thresholdCents: dto.thresholdCents ?? null,
        discountCents: dto.discountCents ?? null,
        discountRate: dto.discountRate ?? null,
        validDays: dto.validDays ?? 30,
        pointsAmount: dto.pointsAmount ?? null,
        weight: dto.weight ?? 10,
        enabled: dto.enabled ?? 1,
        sortOrder: dto.sortOrder ?? 0,
      },
    });
  }

  async updateLotteryPrize(id: number, dto: any) {
    const data: any = {};
    for (const k of ['name', 'type', 'couponName', 'couponType', 'thresholdCents', 'discountCents', 'discountRate', 'validDays', 'pointsAmount', 'weight', 'enabled', 'sortOrder']) {
      if (dto[k] !== undefined) data[k] = dto[k];
    }
    await (this.prisma as any).lotteryPrize.update({ where: { id }, data });
    return { ok: true };
  }

  async toggleLotteryPrize(id: number) {
    const p = await (this.prisma as any).lotteryPrize.findUnique({ where: { id } });
    if (!p) throw Errors.paramInvalid('奖品不存在');
    await (this.prisma as any).lotteryPrize.update({ where: { id }, data: { enabled: p.enabled ? 0 : 1 } });
    return { ok: true };
  }

  async deleteLotteryPrize(id: number) {
    await (this.prisma as any).lotteryPrize.delete({ where: { id } });
    return { ok: true };
  }

  // ---------- 用户与通知 ----------
  // —— 充值档位配置（后台可编辑：金额/赠券/张数/开关）——
  async listRechargeTiers() {
    const tiers = await (this.prisma as any).rechargeTier.findMany({ orderBy: [{ sortOrder: 'asc' }, { amount: 'asc' }] });
    const couponIds = [...new Set(tiers.map((t: any) => t.couponId).filter(Boolean))];
    const coupons = couponIds.length
      ? await (this.prisma as any).coupon.findMany({ where: { id: { in: couponIds } }, select: { id: true, name: true } })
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
      const old = await (this.prisma as any).rechargeTier.findUnique({ where: { id } });
      if (!old) throw Errors.paramInvalid('充值档不存在');
      // 编辑表单只回传金额/赠券，未传字段保留原值（排序/开关），避免编辑即重置
      if (dto.sortOrder == null) data.sortOrder = old.sortOrder;
      if (dto.isActive == null) data.isActive = old.isActive;
      await (this.prisma as any).rechargeTier.update({ where: { id }, data });
      return { ok: true };
    }
    const t = await (this.prisma as any).rechargeTier.create({ data });
    return { id: t.id };
  }

  /** 只切启用/停用，不触碰其余字段（编辑保存与启停解耦，见 Recharge 页 toggle） */
  async toggleRechargeTier(id: number) {
    const t = await (this.prisma as any).rechargeTier.findUnique({ where: { id } });
    if (!t) throw Errors.paramInvalid('充值档不存在');
    await (this.prisma as any).rechargeTier.update({ where: { id }, data: { isActive: t.isActive ? 0 : 1 } });
    return { ok: true };
  }

  async deleteRechargeTier(id: number) {    const used = await (this.prisma as any).rechargeOrder.count({ where: { tierId: id } });
    if (used > 0) {
      // 已有充值单引用：停用而非删除，保留历史可查
      await (this.prisma as any).rechargeTier.update({ where: { id }, data: { isActive: 0 } });
      return { ok: true, disabled: true };
    }
    await (this.prisma as any).rechargeTier.delete({ where: { id } });
    return { ok: true };
  }

  // —— 充值记录（用户详情/客诉排查）——
  // —— 积分商城条目 ——
  async listRedeemItems() {
    const items = await (this.prisma as any).redeemItem.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }] });
    if (!items.length) return [];
    const pids = [...new Set(items.map((i: any) => i.productId))];
    const prods = await (this.prisma as any).product.findMany({ where: { id: { in: pids } }, select: { id: true, name: true, mainImages: true } });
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
    const p = await (this.prisma as any).product.findUnique({
      where: { id: productId },
      include: { categoryRel: { select: { preorder: true } } },
    });
    if (!p) throw Errors.paramInvalid('商品不存在');
    if (p.contactOnly === 1) throw Errors.paramInvalid('定制款不支持积分兑换');
    if (p.categoryRel?.preorder === 1) throw Errors.paramInvalid('需预约商品不支持积分兑换（兑换是到店即取）');
    // 校验规格属于该商品
    const specName = dto.specName ? String(dto.specName) : null;
    if (specName && p.specType === 2 && p.specConfig) {
      const ok = (p.specConfig as any[]).some((s: any) => s.name === specName);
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
      const old = await (this.prisma as any).redeemItem.findUnique({ where: { id } });
      if (!old) throw Errors.paramInvalid('兑换项不存在');
      // 编辑表单只回传商品/积分，未传字段保留原值（排序/开关），避免编辑即重置
      if (dto.sortOrder == null) data.sortOrder = old.sortOrder;
      if (dto.isActive == null) data.isActive = old.isActive;
      await (this.prisma as any).redeemItem.update({ where: { id }, data });
      return { ok: true };
    }
    const it = await (this.prisma as any).redeemItem.create({ data });
    return { id: it.id };
  }

  /** 只切上/下架，不触碰其余字段（编辑保存与启停解耦，见 Redeem 页 toggle） */
  async toggleRedeemItem(id: number) {
    const it = await (this.prisma as any).redeemItem.findUnique({ where: { id } });
    if (!it) throw Errors.paramInvalid('兑换项不存在');
    await (this.prisma as any).redeemItem.update({ where: { id }, data: { isActive: it.isActive ? 0 : 1 } });
    return { ok: true };
  }

  async deleteRedeemItem(id: number) {
    await (this.prisma as any).redeemItem.delete({ where: { id } });
    return { ok: true };
  }

  // 兑换记录：redeem 单（redeemItemId 非空）订单，可看取货码/状态
  async listRedeemOrders(status?: number, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 50);
    const where: any = { redeemItemId: { not: null }, deletedAt: null };
    if (status) where.status = status;
    const [list, total] = await Promise.all([
      (this.prisma as any).order.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { items: { select: { productSnapshot: true, specName: true } }, user: { select: { id: true, nickname: true } } },
      }),
      (this.prisma as any).order.count({ where }),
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
      (this.prisma as any).rechargeOrder.findMany({ where, orderBy: { id: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      (this.prisma as any).rechargeOrder.count({ where }),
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
    const dup = await (this.prisma as any).user.findFirst({ where: { phoneHash: hashPhone(phone), deletedAt: null } });
    if (dup) throw Errors.paramInvalid('该手机号已是会员（尾号 ****' + phone.slice(-4) + '），请直接搜索选择，不要重复建档');
    phoneEncrypted = aesEncrypt(phone);
    phoneHash = hashPhone(phone);
    phoneTail = phone.slice(-4);
    // 虚拟 openid（人工建档，不与真实微信冲突）：manual_ + 时间戳 + 随机
    const openid = `manual_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
    const user = await (this.prisma as any).user.create({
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
      (this.prisma as any).user.findMany({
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
      (this.prisma as any).user.count({ where }),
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
    const user = await (this.prisma as any).user.findUnique({
      where: { id, deletedAt: null },
    });
    if (!user) throw Errors.paramInvalid('用户不存在');
    const [paid, inviter] = await Promise.all([
      (this.prisma as any).order.aggregate({
        where: { userId: id, deletedAt: null, payTime: { not: null } },
        _sum: { paidAmount: true },
      }),
      user.invitedBy
        ? (this.prisma as any).user.findUnique({
            where: { id: user.invitedBy },
            select: { id: true, nickname: true },
          })
        : Promise.resolve(null),
    ]);
    const [orderCount, couponCount, addressCount] = await Promise.all([
      (this.prisma as any).order.count({ where: { userId: id, deletedAt: null } }),
      (this.prisma as any).userCoupon.count({ where: { userId: id } }),
      (this.prisma as any).address.count({ where: { userId: id } }),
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
      (this.prisma as any).pointLog.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      (this.prisma as any).pointLog.count({ where: { userId } }),
    ]);
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
  }

  // 后台给用户充值余额（纯记录，不涉及微信支付）
  async rechargeBalance(operatorId: number, userId: number, amount: number, note?: string) {
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId, deletedAt: null } });
    if (!user) throw Errors.paramInvalid('用户不存在');
    if (!Number.isInteger(amount) || amount <= 0) throw Errors.paramInvalid('充值金额需为正整数（分）');
    await this.member.addBalance(userId, amount, MEMBER.BALANCE_RECHARGE, {
      operatorId, remark: note || '后台充值',
    });
    const after = await (this.prisma as any).user.findUnique({ where: { id: userId }, select: { balance: true } });
    return { ok: true, balance: after?.balance ?? 0 };
  }

  // 后台手动调整余额（正加负减，必填原因）：充错扣回 / 线下提现 / 补偿等
  async adjustBalance(operatorId: number, userId: number, amount: number, note?: string) {
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId, deletedAt: null } });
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
    const after2 = await (this.prisma as any).user.findUnique({ where: { id: userId }, select: { balance: true } });
    return { ok: true, balance: after2?.balance ?? 0 };
  }

  async getUserBalanceLogs(userId: number, page = 1, pageSize = 20) {
    const r = await this.member.listBalanceLogs(userId, page, pageSize);
    return { ...r, hasMore: r.page * r.pageSize < r.total };
  }

  async getUserCoupons(userId: number) {
    return (this.prisma as any).userCoupon.findMany({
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
      (this.prisma as any).order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { items: true },
      }),
      (this.prisma as any).order.count({ where }),
    ]);
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
  }

  // 推送站内通知：userIds 为空则发给全部用户
  async pushNotification(dto: { userIds?: number[]; title: string; content?: string; type?: number; link?: string }) {
    const title = (dto.title || '').trim();
    if (!title) throw Errors.paramInvalid('通知标题不能为空');
    let ids = (dto.userIds || []).filter((n) => Number.isInteger(n) && n > 0);
    if (ids.length === 0) {
      const users = await (this.prisma as any).user.findMany({
        where: { deletedAt: null },
        select: { id: true },
      });
      ids = users.map((u: any) => u.id);
    }
    if (ids.length === 0) return { ok: true, pushed: 0 };
    const type = dto.type ?? 5;
    await (this.prisma as any).notification.createMany({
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
