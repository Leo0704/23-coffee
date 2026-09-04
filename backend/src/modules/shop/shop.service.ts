import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { QueueService } from '../../common/queue/queue.service';
import { OrderService } from '../order/order.service';
import { Errors } from '../../common/utils/business';

@Injectable()
export class ShopService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private queue: QueueService,
    private orders: OrderService,
  ) {}

  async detail(id: number) {
    const shop = await (this.prisma as any).shop.findUnique({ where: { id } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    const baker = await (this.prisma as any).user.findUnique({ where: { id: shop.bakerId } });
    return {
      ...shop,
      baker: baker ? { id: baker.id, nickname: baker.nickname, avatar: baker.avatar } : null,
    };
  }

  async update(userId: number, id: number, dto: any) {
    const shop = await (this.prisma as any).shop.findUnique({ where: { id } });
    if (!shop) throw Errors.noPermission();
    if (shop.bakerId !== userId) throw Errors.noPermission();
    return (this.prisma as any).shop.update({ where: { id }, data: dto });
  }

  async products(shopId: number, category?: number) {
    const [list, cats] = await Promise.all([
      (this.prisma as any).product.findMany({
        where: { shopId, isActive: 1, category: category || undefined },
        orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
        include: { categoryRel: { select: { id: true, name: true, parentId: true } } },
      }),
      (this.prisma as any).category.findMany({ where: { shopId }, select: { id: true, name: true } }),
    ]);
    // 补充大分类名（顾客端点单页用它渲染大标签）
    const nameById = new Map(cats.map((c: any) => [c.id, c.name]));
    return list.map((p: any) => ({
      ...p,
      categoryRel: p.categoryRel
        ? { ...p.categoryRel, parentName: p.categoryRel.parentId ? nameById.get(p.categoryRel.parentId) || null : p.categoryRel.name }
        : null,
    }));
  }

  async ensureBaker(userId: number, shopId: number) {
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: shopId } });
    if (!shop || shop.bakerId !== userId) throw Errors.noPermission();
    return shop;
  }

  async capacityMonth(shopId: number, month: string) {
    return this.computeMonthCapacity(shopId, month);
  }

  async capacityDay(shopId: number, date: string) {
    const [y, m, d] = date.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return this.resolveDayCapacity(shopId, dt, today);
  }

  private async computeMonthCapacity(shopId: number, month: string) {
    const [y, m] = month.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    const days: any[] = [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (let d = 1; d <= lastDay; d++) {
      const date = new Date(y, m - 1, d);
      const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const info = await this.resolveDayCapacity(shopId, date, today);
      days.push({ date: dateStr, ...info });
    }
    return { shopId, month, days };
  }

  private async resolveDayCapacity(shopId: number, date: Date, today: Date) {
    if (date < today) return { status: 'passed', remaining: 0, max: 0 };
    const daily = await (this.prisma as any).shopCapacityDaily.findUnique({
      where: { shopId_date: { shopId, date } },
    });
    if (daily?.closed) return { status: 'closed', remaining: 0, max: 0 };
    if (daily && daily.maxCapacity === 0) return { status: 'closed', remaining: 0, max: 0 };
    if (daily) {
      const remaining = Math.max(0, daily.maxCapacity - daily.usedCount);
      return { status: remaining > 0 ? 'available' : 'full', remaining, max: daily.maxCapacity };
    }
    const weekday = date.getDay();
    const rule = await (this.prisma as any).shopCapacityRule.findFirst({
      where: { shopId, type: 1, weekday, enabled: 1 },
    });
    if (!rule) return { status: 'available', remaining: 999, max: 999 };
    const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const capKey = this.redis.capacityKey(shopId, dateKey);
    const cached = await this.redis.get(capKey);
    // 缓存存的是剩余量，不是已用量
    const remaining = cached !== null ? Math.max(0, Number(cached)) : rule.maxCapacity;
    return { status: remaining > 0 ? 'available' : 'full', remaining, max: rule.maxCapacity };
  }

  async listRules(userId: number, shopId: number) {
    await this.ensureBaker(userId, shopId);
    return (this.prisma as any).shopCapacityRule.findMany({ where: { shopId } });
  }

  async addRule(userId: number, shopId: number, dto: any) {
    await this.ensureBaker(userId, shopId);
    return (this.prisma as any).shopCapacityRule.create({
      data: {
        shopId,
        type: dto.type,
        weekday: dto.weekday,
        specificDate: dto.specificDate ? new Date(dto.specificDate) : null,
        maxCapacity: dto.maxCapacity,
        enabled: dto.enabled ?? 1,
        note: dto.note,
      },
    });
  }

  async updateRule(userId: number, shopId: number, rid: number, dto: any) {
    await this.ensureBaker(userId, shopId);
    return (this.prisma as any).shopCapacityRule.updateMany({
      where: { id: rid, shopId },
      data: { ...dto, specificDate: dto.specificDate ? new Date(dto.specificDate) : undefined },
    });
  }

  async delRule(userId: number, shopId: number, rid: number) {
    await this.ensureBaker(userId, shopId);
    await (this.prisma as any).shopCapacityRule.deleteMany({ where: { id: rid, shopId } });
    return { ok: true };
  }

  async closeDay(userId: number, shopId: number, dto: { date: string; reason: string }) {
    await this.ensureBaker(userId, shopId);
    const [y, m, d] = dto.date.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    // 待付款订单直接取消；已付款订单只通知，由顾客决定是否申请退款
    const orders = await (this.prisma as any).order.findMany({
      where: { shopId, pickupDate: date, status: { in: [1, 2, 3, 4, 5, 6, 7] } },
      include: { items: true },
    });
    let autoCancelled = 0;
    for (const o of orders) {
      if (o.status === 1) {
        if (!(await this.orders.canCancelUnpaid(o))) continue;
        const r = await (this.prisma as any).order.updateMany({
          where: { id: o.id, status: 1 },
          data: { status: 10, cancelledAt: new Date() },
        });
        if (r.count !== 1) continue;
        autoCancelled += 1;
        await this.orders.releaseUnpaidSideEffects(o, o.items, 'cancel-restore');
        await (this.prisma as any).orderStatusLog.create({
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
    await (this.prisma as any).shopCapacityDaily.upsert({
      where: { shopId_date: { shopId, date } },
      create: { shopId, date, maxCapacity: 0, usedCount: 0, closed: 1 },
      update: { closed: 1, maxCapacity: 0 },
    });
    return { ok: true, affectedOrders: orders.length, autoCancelled };
  }
}