import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { signToken } from '../../common/utils/jwt';
import { Errors } from '../../common/utils/business';
import { ProductService } from '../product/product.service';
import { OrderService } from '../order/order.service';
import { ShopService } from '../shop/shop.service';
import { MemberService } from '../member/member.service';
import { MEMBER } from '../member/member.constants';
import { beijingMonthRange, beijingStartOfDay, beijingYmd } from '../../common/utils/beijing-time';
import { getLogger } from '../../common/logger/logger';

const logger = getLogger('Admin');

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

  async login(username: string, password: string) {
    const adminUser = process.env.ADMIN_USER || 'admin';
    const adminPass = process.env.ADMIN_PASS || '';
    // 登录限流：同一账号连续猜错 5 次锁 15 分钟，防密码爆破
    const failKey = `admin:fail:${username}`;
    const locked = Number((await this.redis.get(failKey)) || 0);
    if (locked >= MAX_FAILS) throw Errors.paramInvalid('尝试次数过多，请 15 分钟后再试');
    // 未配置密码时直接拒登，不提供任何默认密码
    if (!adminPass || username !== adminUser || password !== adminPass) {
      const fails = await this.redis.incr(failKey);
      if (fails >= MAX_FAILS) await this.redis.raw.expire(failKey, LOCK_SECONDS);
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
    // 首页工作台：看“今天要交付的单”（pickupDate=今天），不按支付时间——
    // 昨晚付款、今早取货的单必须出现在今天；今早付款、明天取的预订单不应混入今天。
    // pickupDate 是 @db.Date，订单创建/关单查询统一用 Date.UTC 的“北京日历日 0 点”Date 存/查。
    // 这里按北京时间取今天的年月日，再用 Date.UTC 构造查询值（与 order.service/closeDay 一致）。
    const ymd = beijingYmd();
    const todayStart = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day));
    // 今日有效订单 = 已支付未退未取消（含已完成）
    const paidStatuses = [2, 8];
    const doingStatuses = [2];
    const [paidTotal, todayOrders, todayRevenue, doingList] = await Promise.all([
      (this.prisma as any).order.count({ where: { pickupDate: todayStart, status: { in: doingStatuses } } }),
      // 今日订单数：pickupDate=今天的有效订单总数
      (this.prisma as any).order.count({ where: { pickupDate: todayStart, status: { in: paidStatuses } } }),
      // 今日实收：pickupDate=今天的有效订单实付合计
      (this.prisma as any).order.aggregate({ where: { pickupDate: todayStart, status: { in: paidStatuses } }, _sum: { paidAmount: true } }),
      // 今日待办明细：今天要交付、进行中的单，按取货时间排（无时段的排最后，避免 NULL 顶到最前）
      (this.prisma as any).order.findMany({
        where: { pickupDate: todayStart, status: { in: doingStatuses } },
        orderBy: [{ pickupTimeStart: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
        take: 30,
        select: {
          id: true, orderNo: true, status: true, deliveryType: true, payMethod: true, pickupCode: true,
          finalAmount: true, notes: true, pickupTimeStart: true, pickupTimeEnd: true, items: true,
        },
      }),
    ]);
    // 时间格式化：MySQL TIME 列被 Prisma 读成 1970 基准 Date，其 UTC 时刻即营业时刻
    const fmt = (v: any) => { const m = String(v instanceof Date ? v.toISOString() : (v ?? '')).match(/(\d{2}):(\d{2})/); return m ? `${m[1]}:${m[2]}` : ''; };
    // 与订单详情页一致的动作表（不含 4——4 按 deliveryType 单独处理）
    const nextOf = (s: number): { label: string; to: number }[] => {
      if (s === 2) return [{ label: '标记完成', to: 8 }];
      return [];
    };
    const list = doingList.map((o: any) => {
      const qty = (o.items || []).reduce((s: number, it: any) => s + (it.qty || 0), 0);
      const name = o.items?.[0]?.productSnapshot?.name;
      return {
        id: o.id,
        orderNo: o.orderNo,
        status: o.status,
        deliveryType: o.deliveryType,
        payMethod: o.payMethod,
        pickupCode: o.pickupCode,
        finalAmount: o.finalAmount,
        notes: o.notes,
        _pickupStart: fmt(o.pickupTimeStart),
        _pickupEnd: fmt(o.pickupTimeEnd),
        _qty: qty,
        _itemsText: qty > 1 ? (name ? `${name} 等${qty}件` : `共${qty}件`) : (name || ''),
        _deliveryText: o.deliveryType === 2 ? '配送' : '自提',
        _isCash: o.payMethod === 9,
        _nextActions: nextOf(o.status),
      };
    });
    return {
      paidCount: paidTotal,
      todayOrders,
      todayRevenue: todayRevenue._sum.paidAmount || 0,
      todayList: list,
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
      if (a >= b) throw Errors.paramInvalid('开门必须早于打烊');
    }
    delete data.pickupSlots;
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
    const [list, total] = await Promise.all([
      (this.prisma as any).order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { items: true, shop: true },
      }),
      (this.prisma as any).order.count({ where }),
    ]);
    return {
      list: list.map((o: any) => {
        const fmt = (v: any) => { const m = String(v || '').match(/(\d{2}):(\d{2})/); return m ? `${m[1]}:${m[2]}` : ''; };
        return { ...o, _pickupStart: fmt(o.pickupTimeStart), _pickupEnd: fmt(o.pickupTimeEnd) };
      }),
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
        statusLogs: { orderBy: { createdAt: 'asc' } },
        progress: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!order) return null;
    const fmt = (v: any) => { const m = String(v || '').match(/(\d{2}):(\d{2})/); return m ? `${m[1]}:${m[2]}` : ''; };
    return { ...order, _pickupStart: fmt(order.pickupTimeStart), _pickupEnd: fmt(order.pickupTimeEnd) };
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
      try {
        await this.member.onOrderRefunded(order.id, refund);
      } catch (e) {
        logger.error({ orderId: order.id, err: e?.message || e }, 'void-balance-order member-refund');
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
    const cashUserId = shop.bakerId || uid; // 现金单挂店主账号下做记录（不影响任何顾客账号）
    const ret = await this.order.create(cashUserId, { ...dto, shopId: shop.id }, { paidByAdmin: true });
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
  async listUsers(keyword?: string, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = { deletedAt: null, role: 1 };
    const kw = (keyword || '').trim();
    if (kw) {
      where.OR = [
        { nickname: { contains: kw } },
        { invitationCode: kw },
      ];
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
          invitedBy: true, lastLoginAt: true, createdAt: true,
          _count: { select: { orders: true } },
        },
      }),
      (this.prisma as any).user.count({ where }),
    ]);
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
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
    // 不回传敏感字段（openid/unionid/加密手机号/手机号哈希）给后台前端，其余字段照旧
    const safeUser: any = { ...user };
    delete safeUser.openid;
    delete safeUser.unionid;
    delete safeUser.phoneEncrypted;
    delete safeUser.phoneHash;
    return {
      ...safeUser,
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
}
