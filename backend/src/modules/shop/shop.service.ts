import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { QueueService } from '../../common/queue/queue.service';
import { Errors } from '../../common/utils/business';

@Injectable()
export class ShopService {
  constructor(private prisma: PrismaService, private redis: RedisService, private queue: QueueService) {}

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
    return (this.prisma as any).product.findMany({
      where: { shopId, isActive: 1, category: category || undefined },
      orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
    });
  }

  async reviews(shopId: number, page: number, pageSize: number) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const [list, total] = await Promise.all([
      (this.prisma as any).review.findMany({
        where: { shopId, status: 1 },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      (this.prisma as any).review.count({ where: { shopId, status: 1 } }),
    ]);
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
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
    const dateKey = date.toISOString().slice(0, 10);
    const usedKey = this.redis.capacityKey(shopId, dateKey);
    const cached = await this.redis.get(usedKey);
    const used = cached ? Number(cached) : 0;
    const remaining = Math.max(0, rule.maxCapacity - used);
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
    const date = new Date(y, m - 1, d);
    const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    // 待付款订单直接取消；已付款订单只通知，由顾客决定是否申请退款
    const orders = await (this.prisma as any).order.findMany({
      where: { shopId, pickupDate: date, status: { in: [1, 2, 3, 4, 5, 6, 7] } },
      include: { items: true },
    });
    let autoCancelled = 0;
    for (const o of orders) {
      if (o.status === 1) {
        const r = await (this.prisma as any).order.updateMany({
          where: { id: o.id, status: 1 },
          data: { status: 10, cancelledAt: new Date() },
        });
        if (r.count !== 1) continue;
        autoCancelled += 1;
        // 回补产能
        const totalQty = o.items.reduce((s: number, it: any) => s + it.qty, 0);
        const key = this.redis.capacityKey(shopId, dateStr);
        const exists = await this.redis.get(key);
        if (exists !== null) await this.redis.raw.incrby(key, totalQty);
        const daily = await (this.prisma as any).shopCapacityDaily.findUnique({
          where: { shopId_date: { shopId, date } },
        });
        if (daily) {
          await (this.prisma as any).shopCapacityDaily.update({
            where: { id: daily.id },
            data: { usedCount: Math.max(0, daily.usedCount - totalQty) },
          });
        }
        // 回补固定库存
        for (const it of o.items) {
          await (this.prisma as any).product.updateMany({
            where: { id: it.productId, stock: { not: null } },
            data: { stock: { increment: it.qty } },
          });
        }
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