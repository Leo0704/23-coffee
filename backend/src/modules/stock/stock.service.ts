import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { Errors } from '../../common/utils/business';

// 库存统一入口：任何 stock 变动必须经过这里，保证流水完整可对账
export type StockReason = 'order-deduct' | 'cancel-restore' | 'refund-restore' | 'timeout-restore' | 'manual' | 'sold-out' | 'restock' | 'daily-reset';

function timeHHmm(v?: string): string {
  if (!v) return '';
  const m = String(v).match(/(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : '';
}
function hhmmOf(d?: Date | null): string {
  if (!d) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function toMin(s: string): number {
  const [h, m] = (s || '').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}
function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

@Injectable()
export class StockService {
  private readonly logger = new Logger('Stock');
  constructor(private prisma: PrismaService, private redis: RedisService) {}

  // 扣减（负 change）：库存不足返回 false，调用方决定报错
  async deduct(productId: number, qty: number, reason: StockReason, orderId?: number): Promise<boolean> {
    return this.apply(productId, -qty, reason, orderId);
  }

  // 回补（正 change）
  async restore(productId: number, qty: number, reason: StockReason, orderId?: number): Promise<void> {
    await this.apply(productId, qty, reason, orderId);
  }

  // 核心：条件更新防并发 + 写流水（after 取更新后的真实值）
  private async apply(productId: number, change: number, reason: StockReason, orderId?: number): Promise<boolean> {
    if (!change) return true;
    const p = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { categoryRel: { select: { madeNow: true } } },
    });
    if (!p) return false;
    if (p.categoryRel?.madeNow === 1) return true; // 现做不记件数
    if (p.stock === null || p.stock === undefined) return change < 0 ? false : true;
    if (change < 0 && p.stock + change < 0) return false;
    // 条件扣减(防并发超扣) + 读回真实值 + 写流水 同一事务：杜绝「扣了库存没流水」的分叉
    try {
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const claimed = await tx.product.updateMany({
          where: { id: productId, stock: { gte: -change } },
          data: { stock: { increment: change } },
        });
        if (claimed.count !== 1) throw new Error('no-claim');
        // after 取更新后的真实值：并发扣减下预读的 p.stock 已过期，用它算 after 会记错账
        const afterRow = await tx.product.findUnique({ where: { id: productId }, select: { stock: true } });
        await tx.stockLog.create({
          data: { productId, changeAmount: change, afterAmount: afterRow?.stock ?? p.stock + change, reason, orderId: orderId ?? null },
        });
      });
      return true;
    } catch (e: any) {
      if (e?.message !== 'no-claim') throw e;
      return false; // 并发下已被其他单扣到不足：本单算失败，调用方回滚订单
    }
  }

  // 后台手动改库存（补货/盘点/售罄）：直接设为目标值，流水记差额
  async setStock(productId: number, target: number, operatorId: number, note?: string) {
    const p = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { categoryRel: { select: { madeNow: true } } },
    });
    if (!p) throw Errors.paramInvalid('商品不存在');
    const target0 = Math.max(0, Math.floor(target));
    if (p.categoryRel?.madeNow === 1) throw Errors.paramInvalid('现做商品不记库存');
    const current = p.stock == null ? 0 : p.stock;
    const change = target0 - current;
    if (change === 0) return { ok: true, stock: current };
    await this.prisma.product.update({ where: { id: productId }, data: { stock: target0 } });
    const reason: StockReason = target0 === 0 ? 'sold-out' : current === 0 ? 'restock' : 'manual';
    await this.prisma.stockLog.create({
      data: { productId, changeAmount: change, afterAmount: target0, reason, operatorId, note: note ?? null },
    });
    return { ok: true, stock: target0 };
  }

  // 后台库存一览
  async overview() {
    const list = await this.prisma.product.findMany({
      where: { isActive: 1 },
      orderBy: [{ categoryId: 'asc' }, { id: 'asc' }],
      include: { categoryRel: { select: { name: true, parentId: true, madeNow: true } } },
    });
    return list.map((p: any) => ({
      id: p.id,
      name: p.name,
      categoryId: p.categoryId,
      categoryName: p.categoryRel?.name || '',
      stockType: p.categoryRel?.madeNow === 1 ? 'instant' : 'counted',
      stock: p.stock,
      dailyQuota: p.dailyQuota,
      salesCount: p.salesCount,
    }));
  }

  async setQuota(productId: number, quota: number) {
    const p = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { categoryRel: { select: { madeNow: true } } },
    });
    if (!p) throw Errors.paramInvalid('商品不存在');
    if (p.categoryRel?.madeNow === 1) throw Errors.paramInvalid('现做商品不设定额');
    const q = Math.max(0, Math.floor(quota));
    await this.prisma.product.update({ where: { id: productId }, data: { dailyQuota: q } });
    return { ok: true, dailyQuota: q };
  }

  // 到店开门时间后，把记库存商品的当日余量补回定额。每店每天只跑一次。
  async resetAtOpen() {
    const shops = await this.prisma.shop.findMany({ where: { status: 1 } });
    const now = new Date();
    const dateStr = ymd(now);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    for (const shop of shops) {
      const open = timeHHmm(hhmmOf(shop.pickupStart)) || '10:00';
      if (nowMin < toMin(open)) continue;
      const key = `stock:daily-reset:${shop.id}:${dateStr}`;
      const nx = await this.redis.raw.set(key, '1', 'EX', 36 * 3600, 'NX');
      if (!nx) continue;
      const n = await this.resetShop(shop.id);
      if (n) this.logger.log(`shop ${shop.id} daily stock reset: ${n}`);
    }
  }

  private async resetShop(shopId: number): Promise<number> {
    const list = await this.prisma.product.findMany({
      where: { shopId, isActive: 1, dailyQuota: { not: null } },
      include: { categoryRel: { select: { madeNow: true } } },
    });
    let n = 0;
    for (const p of list) {
      if (p.categoryRel?.madeNow === 1) continue;
      const quota = Math.max(0, Math.floor(p.dailyQuota));
      const current = p.stock == null ? 0 : p.stock;
      const change = quota - current;
      if (!change) continue;
      await this.prisma.product.update({ where: { id: p.id }, data: { stock: quota } });
      await this.prisma.stockLog.create({
        data: { productId: p.id, changeAmount: change, afterAmount: quota, reason: 'daily-reset', note: '开门补定额' },
      });
      n += 1;
    }
    return n;
  }

  // 流水（按商品或全店）
  async logs(productId: number | undefined, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = productId ? { productId } : {};
    const [list, total] = await Promise.all([
      this.prisma.stockLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { product: { select: { id: true, name: true } } },
      }),
      this.prisma.stockLog.count({ where }),
    ]);
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
  }
}
