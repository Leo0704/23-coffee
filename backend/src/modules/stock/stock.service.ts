import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';
import { RedisService } from '../../common/redis/redis.service';
import { beijingNowParts, hhmmOfUtcTime } from '../../common/utils/beijing-time';

// 库存统一入口：任何 stock 变动必须经过这里，保证流水完整可对账
export type StockReason = 'order-deduct' | 'cancel-restore' | 'timeout-restore' | 'manual' | 'sold-out' | 'restock' | 'daily-reset';

// mysql TIME 读回为 1970 基准 UTC Date，必须用 toISOString 口径（本地 getHours 会 +8）
function timeHHmm(v?: string): string {
  return hhmmOfUtcTime(v) || '';
}
function toMin(s: string): number {
  const [h, m] = (s || '').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

/** 取当日开门分钟数：TIME 列 UTC 口径 + 北京时间当日分钟。提取纯函数供单测 */
export function openMinuteOfPickupStart(pickupStart: unknown, _now: Date): number {
  const open = timeHHmm(hhmmOfUtcTime(pickupStart)) || '10:00';
  return toMin(open);
}

/** 现做判定：商品级 stockMode 为权威（1=现做）；stockMode 缺失才回退读分类模板 madeNow（迁移前存量/测试夹具兜底） */
export function isInstantProduct(p: any): boolean {
  if (!p) return false;
  if (p.stockMode != null) return Number(p.stockMode) === 1;
  return p.categoryRel?.madeNow === 1;
}

@Injectable()
export class StockService {
  private readonly logger = new Logger('Stock');
  constructor(private prisma: PrismaService, private redis: RedisService) {}

  // 扣减（负 change）：库存不足返回 false，调用方决定报错。
  // 注意必须透传 applyOn 的布尔结果——这是测试发现的：原来无条件 return true，
  // 「预读不足」分支的 false 会被吞掉（当前生产链路只用 deductInTx，此方法暂时无人调用，
  // 但它是公开 API，留着错误语义迟早被人接上）。
  async deduct(productId: number, qty: number, reason: StockReason, orderId?: number): Promise<boolean> {
    try {
      return await this.prisma.$transaction((tx: Prisma.TransactionClient) =>
        this.applyOn(tx, productId, -qty, reason, orderId),
      );
    } catch (e: any) {
      if (e?.message !== 'no-claim') throw e;
      return false; // 并发下已被其他单扣到不足：本单算失败，调用方回滚订单
    }
  }

  /** P0-3 单事务化（与 deductInTx 对称）：在调用方提供的事务内回补，不开新事务。
   *  扣减侧早就做了单事务化（见上面 deductInTx 的注释），回补侧漏了同一个改造：
   *  多件商品逐条 await、每条自开一个事务，补到第 2 件抛错时第 1 件已提交回库，
   *  而订单状态回滚不会把已加回的库存退回去 → 库存虚高 → 超卖。 */
  async restoreInTx(tx: Prisma.TransactionClient, productId: number, qty: number, reason: StockReason, orderId?: number): Promise<boolean> {
    return await this.applyOn(tx, productId, qty, reason, orderId);
  }

  /** 批量回补：全部条目在**同一个事务**内完成，任一条失败则整批回滚，不会留半截库存。 */
  async restoreAllInTx(
    tx: Prisma.TransactionClient,
    items: { productId: number; qty: number }[],
    reason: StockReason,
    orderId?: number,
  ): Promise<void> {
    for (const it of items) await this.applyOn(tx, it.productId, it.qty, reason, orderId);
  }

  /** P0 单事务化：在调用方提供的事务内扣减（不开新事务，与建单同事务保证原子）。
   *  库存不足 / 并发已扣到不足 → 返回 false，由调用方抛业务错误中止事务。 */
  async deductInTx(tx: Prisma.TransactionClient, productId: number, qty: number, reason: StockReason, orderId?: number): Promise<boolean> {
    try {
      return await this.applyOn(tx, productId, -qty, reason, orderId);
    } catch (e: any) {
      if (e?.message !== 'no-claim') throw e;
      return false;
    }
  }

  // 核心：条件更新防并发 + 写流水（after 取更新后的真实值），在传入连接上执行、不开新事务
  private async applyOn(db: PrismaService | Prisma.TransactionClient, productId: number, change: number, reason: StockReason, orderId?: number): Promise<boolean> {
    if (!change) return true;
    const p = await db.product.findUnique({
      where: { id: productId },
      include: { categoryRel: { select: { madeNow: true } } },
    });
    if (!p) return false;
    if (isInstantProduct(p)) return true; // 现做不记件数
    if (p.stock === null || p.stock === undefined) return change < 0 ? false : true;
    if (change < 0 && p.stock + change < 0) return false;
    // 条件扣减(防并发超扣) + 读回真实值 + 写流水：杜绝「扣了库存没流水」的分叉（同事务由调用方保证）
    const claimed = await db.product.updateMany({
      where: { id: productId, stock: { gte: -change } },
      data: { stock: { increment: change } },
    });
    if (claimed.count !== 1) throw new Error('no-claim');
    // after 取更新后的真实值：并发扣减下预读的 p.stock 已过期，用它算 after 会记错账
    const afterRow = await db.product.findUnique({ where: { id: productId }, select: { stock: true } });
    await db.stockLog.create({
      data: { productId, changeAmount: change, afterAmount: afterRow?.stock ?? p.stock + change, reason, orderId: orderId ?? null },
    });
    return true;
  }

  // 后台手动改库存（补货/盘点/售罄）：直接设为目标值，流水记差额。事务内重读现值再算差额，防并发覆盖
  async setStock(productId: number, target: number, operatorId: number, note?: string) {
    const p = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { categoryRel: { select: { madeNow: true } } },
    });
    if (!p) throw new BizError(ErrorCode.PRODUCT_NOT_FOUND);
    const target0 = Math.max(0, Math.floor(target));
    if (isInstantProduct(p)) throw new BizError(ErrorCode.VALIDATION_ERROR, '现做商品不记库存');
    const reason: StockReason = target0 === 0 ? 'sold-out' : (p.stock == null ? 0 : p.stock) === 0 ? 'restock' : 'manual';
    // 事务内重读现值再算差额/写流水（照抄 apply() 模式），防预读快照覆盖并发订单扣减、防中途崩溃丢流水
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const cur = await tx.product.findUnique({ where: { id: productId }, select: { stock: true } });
      const current = cur?.stock == null ? 0 : cur.stock;
      const change = target0 - current;
      if (change === 0) return;
      await tx.product.update({ where: { id: productId }, data: { stock: target0 } });
      await tx.stockLog.create({
        data: { productId, changeAmount: change, afterAmount: target0, reason, operatorId, note: note ?? null },
      });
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
      stockType: isInstantProduct(p) ? 'instant' : 'counted',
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
    if (!p) throw new BizError(ErrorCode.PRODUCT_NOT_FOUND);
    if (isInstantProduct(p)) throw new BizError(ErrorCode.VALIDATION_ERROR, '现做商品不设定额');
    const q = Math.max(0, Math.floor(quota));
    await this.prisma.product.update({ where: { id: productId }, data: { dailyQuota: q } });
    return { ok: true, dailyQuota: q };
  }

  // 到店开门时间后，把记库存商品的当日余量补回定额。每店每天只跑一次。
  async resetAtOpen() {
    const shops = await this.prisma.shop.findMany();
    const now = new Date();
    const parts = beijingNowParts(now);
    const dateStr = parts.dateStr;
    const nowMin = parts.minuteOfDay;
    // @db.Date 按 UTC 存：今日 0 点的 UTC 口径
    const todayStart = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
    for (const shop of shops) {
      const open = timeHHmm(hhmmOfUtcTime(shop.pickupStart)) || '10:00';
      if (nowMin < toMin(open)) continue;
      const key = `stock:daily-reset:${shop.id}:${dateStr}`;
      const nx = await this.redis.raw.set(key, '1', 'EX', 36 * 3600, 'NX');
      if (!nx) continue;
      try {
        const n = await this.resetShop(shop.id, todayStart);
        if (n) this.logger.log(`shop ${shop.id} daily stock reset: ${n}`);
      } catch (e: any) {
        // 占位已消耗但重置没干完（DB 抖动/进程重启）：释放名额让下一轮（5 分钟后）重试，
        // 否则当天一直沿用昨日余量，热卖品开门后被误判售罄。
        this.logger.error(`shop ${shop.id} daily stock reset failed, release claim for retry: ${e?.message || e}`);
        await this.redis.raw.del(key).catch((): void => undefined);
      }
    }
  }

  private async resetShop(shopId: number, todayStart: Date): Promise<number> {
    const list = await this.prisma.product.findMany({
      where: { shopId, isActive: 1, dailyQuota: { not: null } },
      include: { categoryRel: { select: { madeNow: true } } },
    });
    // 今天已经下过的单（含开门前下的、预约今天取的）在创建时已扣过库存。
    // 开门补库存如果直接设回定额，会把这部分扣减覆盖掉 → 当天多卖。
    // target = 定额 − 已下单数量；之后这些单取消时 restore 会加回自己的数量，正好回到「定额 − 剩余有效单」。
    // 且必须在商品行锁内重算已下单量再落库存：先在事务外快照汇总、再逐个刷绝对值，开门重置期间的新单刚扣的库存会被刷回去（超卖）。
    let n = 0;
    for (const p of list) {
      if (isInstantProduct(p)) continue;
      const quota = Math.max(0, Math.floor(p.dailyQuota));
      const changed = await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ stock: number | null }>>`SELECT stock FROM products WHERE id = ${p.id} FOR UPDATE`;
        const current = rows[0]?.stock == null ? 0 : Number(rows[0].stock);
        const todayOrders = await tx.order.findMany({
          where: { shopId, pickupDate: todayStart, status: { in: [1, 2, 8] }, deletedAt: null },
          select: { items: { select: { productId: true, qty: true, stockDeducted: true } } },
        });
        let usedQty = 0;
        for (const o of todayOrders) {
          for (const it of o.items || []) {
            if (it.productId !== p.id) continue;
            // 预约单没扣到店现货（stockDeducted=0），不占当天现货；老数据缺失按 1 算。
            if (Number((it as any).stockDeducted ?? 1) === 0) continue;
            usedQty += Number(it.qty) || 0;
          }
        }
        const target = Math.max(0, quota - usedQty);
        const change = target - current;
        if (!change) return false;
        await tx.product.update({ where: { id: p.id }, data: { stock: target } });
        await tx.stockLog.create({
          data: {
            productId: p.id, changeAmount: change, afterAmount: target, reason: 'daily-reset',
            note: usedQty ? `开门补定额（当日已下单 ${usedQty} 件）` : '开门补定额',
          },
        });
        return true;
      });
      if (changed) n += 1;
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
