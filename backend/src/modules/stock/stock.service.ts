import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Errors } from '../../common/utils/business';

// 库存统一入口：任何 stock 变动必须经过这里，保证流水完整可对账
export type StockReason = 'order-deduct' | 'cancel-restore' | 'refund-restore' | 'timeout-restore' | 'manual' | 'sold-out' | 'restock';

@Injectable()
export class StockService {
  constructor(private prisma: PrismaService) {}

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
    const p = await (this.prisma as any).product.findUnique({ where: { id: productId } });
    if (!p || p.stock === null || p.stock === undefined) return change < 0 ? false : true; // 按日产能商品不记库存账
    if (change < 0 && p.stock + change < 0) return false;
    const updated = await (this.prisma as any).product.updateMany({
      where: { id: productId, stock: { gte: -change } },
      data: { stock: { increment: change } },
    });
    if (updated.count !== 1) return false;
    const after = p.stock + change;
    await (this.prisma as any).stockLog.create({
      data: { productId, changeAmount: change, afterAmount: after, reason, orderId: orderId ?? null },
    });
    return true;
  }

  // 后台手动改库存（补货/盘点/售罄）：直接设为目标值，流水记差额
  async setStock(productId: number, target: number, operatorId: number, note?: string) {
    const p = await (this.prisma as any).product.findUnique({ where: { id: productId } });
    if (!p) throw Errors.paramInvalid('商品不存在');
    const target0 = Math.max(0, Math.floor(target));
    if (p.stock === null || p.stock === undefined) throw Errors.paramInvalid('该商品按日产能计，不走固定库存');
    const change = target0 - p.stock;
    if (change === 0) return { ok: true, stock: p.stock };
    await (this.prisma as any).product.update({ where: { id: productId }, data: { stock: target0 } });
    const reason: StockReason = target0 === 0 ? 'sold-out' : p.stock === 0 ? 'restock' : 'manual';
    await (this.prisma as any).stockLog.create({
      data: { productId, changeAmount: change, afterAmount: target0, reason, operatorId, note: note ?? null },
    });
    return { ok: true, stock: target0 };
  }

  // 后台库存一览
  async overview() {
    const list = await (this.prisma as any).product.findMany({
      where: { isActive: 1 },
      orderBy: [{ categoryId: 'asc' }, { id: 'asc' }],
      include: { categoryRel: { select: { name: true, parentId: true } } },
    });
    return list.map((p: any) => ({
      id: p.id,
      name: p.name,
      categoryName: p.categoryRel?.name || '',
      stockType: p.stock === null || p.stock === undefined ? 'daily' : 'fixed',
      stock: p.stock,
      salesCount: p.salesCount,
    }));
  }

  // 流水（按商品或全店）
  async logs(productId: number | undefined, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = productId ? { productId } : {};
    const [list, total] = await Promise.all([
      (this.prisma as any).stockLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { product: { select: { id: true, name: true } } },
      }),
      (this.prisma as any).stockLog.count({ where }),
    ]);
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
  }
}
