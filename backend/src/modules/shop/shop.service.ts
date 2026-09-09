import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { QueueService } from '../../common/queue/queue.service';
import { OrderService } from '../order/order.service';
import { Errors } from '../../common/utils/business';
import { beijingNowParts } from '../../common/utils/beijing-time';

/** 北京日历今天 0 点的 UTC Date（用于 @db.Date 比较，与 capacityDay 的 UTC 构造同口径） */
function beijingTodayStart(): Date {
  const p = beijingNowParts();
  return new Date(Date.UTC(p.year, p.month - 1, p.day));
}

@Injectable()
export class ShopService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private queue: QueueService,
    private orders: OrderService,
  ) {}

  async detail(id: number) {
    const shop = await this.prisma.shop.findUnique({ where: { id } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    const baker = await this.prisma.user.findUnique({ where: { id: shop.bakerId } });
    return {
      ...shop,
      baker: baker ? { id: baker.id, nickname: baker.nickname, avatar: baker.avatar } : null,
    };
  }

  async update(userId: number, id: number, dto: any) {
    const shop = await this.prisma.shop.findUnique({ where: { id } });
    if (!shop) throw Errors.noPermission();
    if (shop.bakerId !== userId) throw Errors.noPermission();
    return this.prisma.shop.update({ where: { id }, data: dto });
  }

  async products(shopId: number, categoryId?: number) {
    // categoryId 参数 = 小分类 id；不传返回全部启用商品。菜单页按“小分类”过滤即走这里。
    const [list, cats] = await Promise.all([
      this.prisma.product.findMany({
        where: { shopId, isActive: 1, ...(categoryId ? { categoryId } : {}) },
        orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
        include: { categoryRel: { select: { id: true, name: true, parentId: true, preorder: true } } },
      }),
      this.prisma.category.findMany({ where: { shopId }, select: { id: true, name: true } }),
    ]);
    // 补充大分类名（顾客端点单页用它渲染大标签）
    const nameById = new Map(cats.map((c: any) => [c.id, c.name]));
    return list.map((p: any) => ({
      ...p,
      preorder: p.categoryRel?.preorder === 1 ? 1 : 0,
      categoryRel: p.categoryRel
        ? { ...p.categoryRel, parentName: p.categoryRel.parentId ? nameById.get(p.categoryRel.parentId) || null : p.categoryRel.name }
        : null,
    }));
  }

  async ensureBaker(userId: number, shopId: number) {
    const shop = await this.prisma.shop.findUnique({ where: { id: shopId } });
    if (!shop || shop.bakerId !== userId) throw Errors.noPermission();
    return shop;
  }

  async capacityMonth(shopId: number, month: string) {
    return this.computeMonthCapacity(shopId, month);
  }

  async capacityDay(shopId: number, date: string) {
    const [y, m, d] = date.split('-').map(Number);
    // @db.Date 列 Prisma 按 UTC 读写（00:00 UTC），必须用 UTC 构造（本地构造会写到前一天）
    const dt = new Date(Date.UTC(y, m - 1, d));
    const today = beijingTodayStart();
    return this.resolveDayCapacity(shopId, dt, today);
  }

  private async computeMonthCapacity(shopId: number, month: string) {
    const [y, m] = month.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const days: any[] = [];
    const today = beijingTodayStart();
    for (let d = 1; d <= lastDay; d++) {
      const date = new Date(Date.UTC(y, m - 1, d));
      const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const info = await this.resolveDayCapacity(shopId, date, today);
      days.push({ date: dateStr, ...info });
    }
    return { shopId, month, days };
  }

  private async resolveDayCapacity(shopId: number, date: Date, today: Date) {
    if (date < today) return { status: 'passed', remaining: 0, max: 0 };
    const daily = await this.prisma.shopCapacityDaily.findUnique({
      where: { shopId_date: { shopId, date } },
    });
    if (daily?.closed) return { status: 'closed', remaining: 0, max: 0 };
    if (daily && daily.maxCapacity === 0) return { status: 'closed', remaining: 0, max: 0 };
    if (daily) {
      const remaining = Math.max(0, daily.maxCapacity - daily.usedCount);
      return { status: remaining > 0 ? 'available' : 'full', remaining, max: daily.maxCapacity };
    }
    // 产能规则已移除：无“紧急关单”的日期不限制（999 可约）
    return { status: 'available', remaining: 999, max: 999 };
  }

  async closeDay(userId: number, shopId: number, dto: { date: string; reason: string }) {
    await this.ensureBaker(userId, shopId);
    const [y, m, d] = dto.date.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    const orders = await this.prisma.order.findMany({
      where: { shopId, pickupDate: date, status: { in: [1, 2] } },
      include: { items: true },
    });
    let autoCancelled = 0;
    for (const o of orders) {
      if (o.status === 1) {
        if (!(await this.orders.canCancelUnpaid(o))) continue;
        const r = await this.prisma.order.updateMany({
          where: { id: o.id, status: 1 },
          data: { status: 10, cancelledAt: new Date() },
        });
        if (r.count !== 1) continue;
        autoCancelled += 1;
        await this.orders.releaseUnpaidSideEffects(o, o.items, 'cancel-restore');
        await this.prisma.orderStatusLog.create({
          data: { orderId: o.id, fromStatus: 1, toStatus: 10, operatorType: 3, operatorId: userId, note: 'emergency-close' },
        });
      }
      this.queue.enqueueNotify({
        type: 'emergency-close',
        orderId: o.id,
        userId: o.userId,
        shopId,
        reason: dto.reason,
      });
    }
    await this.prisma.shopCapacityDaily.upsert({
      where: { shopId_date: { shopId, date } },
      create: { shopId, date, maxCapacity: 0, usedCount: 0, closed: 1 },
      update: { closed: 1, maxCapacity: 0 },
    });
    return { ok: true, affectedOrders: orders.length, autoCancelled };
  }
}