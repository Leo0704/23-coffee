import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { signToken } from '../../common/utils/jwt';
import { Errors } from '../../common/utils/business';
import { ProductService } from '../product/product.service';
import { OrderService } from '../order/order.service';
import { ShopService } from '../shop/shop.service';
import { beijingMonthRange } from '../../common/utils/beijing-time';

const MAX_FAILS = 5;
const LOCK_SECONDS = 15 * 60;

@Injectable()
export class AdminService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private product: ProductService,
    private order: OrderService,
    private shop: ShopService,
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
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const [pendingOrders, todayOrders, todayRevenue] = await Promise.all([
      (this.prisma as any).order.count({ where: { status: { in: [1, 2] } } }),
      (this.prisma as any).order.count({ where: { createdAt: { gte: today }, status: { gt: 1 } } }),
      (this.prisma as any).order.aggregate({ where: { payTime: { gte: today } }, _sum: { paidAmount: true } }),
    ]);
    return { pendingOrders, todayOrders, todayRevenue: todayRevenue._sum.paidAmount || 0 };
  }

  async statsOverview() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const { from: monthFrom, to: monthTo } = beijingMonthRange();
    const paidStatuses = { in: [2, 3, 4, 5, 6, 7, 8] };
    const [daily, monthly, totalUsers, monthRows] = await Promise.all([
      (this.prisma as any).order.aggregate({ where: { payTime: { gte: today }, status: paidStatuses }, _sum: { paidAmount: true }, _count: true }),
      (this.prisma as any).order.aggregate({ where: { payTime: { gte: monthFrom, lt: monthTo }, status: paidStatuses }, _sum: { paidAmount: true }, _count: true }),
      (this.prisma as any).user.count(),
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

  // ---------- 店铺 ----------
  async getShop() {
    const shop = await (this.prisma as any).shop.findFirst({ where: { status: 1 } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    return shop;
  }

  async updateShop(userId: number, dto: any) {
    const shop = await (this.prisma as any).shop.findFirst({ where: { status: 1 } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    await this.shop.update(userId, shop.id, dto);
    return { ok: true };
  }

  // ---------- 产品 ----------
  async listProducts() {
    const shop = await (this.prisma as any).shop.findFirst({ where: { status: 1 } });
    if (!shop) return [];
    return this.product.search(undefined, undefined, shop.id);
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

  async setProductIngredients(userId: number, id: number, items: { ingredientId: number; qty?: number; unit?: string }[]) {
    return this.product.setIngredients(userId, id, items);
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
        refunds: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!order) return null;
    const fmt = (v: any) => { const m = String(v || '').match(/(\d{2}):(\d{2})/); return m ? `${m[1]}:${m[2]}` : ''; };
    return { ...order, _pickupStart: fmt(order.pickupTimeStart), _pickupEnd: fmt(order.pickupTimeEnd) };
  }

  async changeOrderStatus(userId: number, id: number, newStatus: number, note?: string) {
    return this.order.changeStatus(userId, id, newStatus, note);
  }

  async addOrderProgress(userId: number, id: number, dto: any) {
    return this.order.addProgress(userId, id, dto);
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
    const where: any = { deletedAt: null };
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
          points: true, birthday: true, paidAmountAccum: true,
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
    return {
      ...user,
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
