import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { signToken } from '../../common/utils/jwt';
import { Errors } from '../../common/utils/business';
import { ProductService } from '../product/product.service';
import { OrderService } from '../order/order.service';
import { ShopService } from '../shop/shop.service';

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
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
    const [daily, monthly, totalUsers] = await Promise.all([
      (this.prisma as any).order.aggregate({ where: { payTime: { gte: today } }, _sum: { paidAmount: true }, _count: true }),
      (this.prisma as any).order.aggregate({ where: { payTime: { gte: monthStart } }, _sum: { paidAmount: true }, _count: true }),
      (this.prisma as any).user.count(),
    ]);
    return {
      dailyRevenue: daily._sum.paidAmount || 0,
      dailyOrders: daily._count,
      monthlyRevenue: monthly._sum.paidAmount || 0,
      monthlyOrders: monthly._count,
      totalUsers,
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
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
  }

  async getOrder(id: number) {
    return (this.prisma as any).order.findUnique({
      where: { id },
      include: {
        items: true,
        shop: true,
        statusLogs: { orderBy: { createdAt: 'asc' } },
        progress: { orderBy: { createdAt: 'asc' } },
        refunds: { orderBy: { createdAt: 'asc' } },
      },
    });
  }

  async changeOrderStatus(userId: number, id: number, newStatus: number, note?: string) {
    return this.order.changeStatus(userId, id, newStatus, note);
  }

  async addOrderProgress(userId: number, id: number, dto: any) {
    return this.order.addProgress(userId, id, dto);
  }

  // ---------- 作品 ----------
  // 管理端需要能看到已下架的作品（才能恢复），不过滤 isActive
  async listWorksAll() {
    const shop = await (this.prisma as any).shop.findFirst({ where: { status: 1 } });
    if (!shop) return [];
    return (this.prisma as any).work.findMany({
      where: { shopId: shop.id },
      orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
    });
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
        discountCents: dto.discountCents,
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
    for (const k of ['name', 'type', 'thresholdCents', 'discountCents', 'validDays', 'totalQuota', 'perUserLimit']) {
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

  // ---------- 抽奖奖池 ----------
  async listLotteryPrizes() {
    return (this.prisma as any).lotteryPrize.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
  }

  async createLotteryPrize(dto: any) {
    return (this.prisma as any).lotteryPrize.create({
      data: {
        name: dto.name,
        type: dto.type,
        thresholdCents: dto.thresholdCents ?? null,
        discountCents: dto.discountCents,
        validDays: dto.validDays,
        weight: dto.weight,
        sortOrder: dto.sortOrder ?? 0,
        enabled: 1,
      },
    });
  }

  async updateLotteryPrize(id: number, dto: any) {
    const data: any = {};
    for (const k of ['name', 'type', 'thresholdCents', 'discountCents', 'validDays', 'weight', 'sortOrder', 'enabled']) {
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

  // ---------- 用户与通知 ----------
  async listUsers(page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const [list, total] = await Promise.all([
      (this.prisma as any).user.findMany({
        where: { deletedAt: null },
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: { id: true, nickname: true, avatar: true, role: true, createdAt: true, _count: { select: { orders: true } } },
      }),
      (this.prisma as any).user.count({ where: { deletedAt: null } }),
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
