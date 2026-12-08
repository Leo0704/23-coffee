import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { isTakeaway } from '../../common/utils/serve';

// Decimal 统一转 number：Prisma 返回 Decimal.js 对象，直接进 JSON 前端没法用
function num(v: any): number {
  return v == null ? 0 : Number(v);
}

function dec(v: any): string {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new BizError(ErrorCode.VALIDATION_ERROR, '数量必须是数字');
  return n.toFixed(2);
}

@Injectable()
export class MaterialService {
  constructor(private prisma: PrismaService) {}

  // ---------- 档案 CRUD ----------

  async list() {
    const list = await this.prisma.material.findMany({
      where: { deletedAt: null },
      orderBy: { id: 'asc' },
    });
    return list.map((m: any) => {
      const stock = num(m.stock);
      const threshold = num(m.alertThreshold);
      return {
        id: m.id,
        name: m.name,
        unit: m.unit,
        stock,
        alertThreshold: threshold,
        // 🟢 正常（≥警戒线）/ 🔴 告急（< 警戒线）；alerted 只影响通知，状态灯看实时量
        alerting: stock < threshold,
        alerted: m.alerted === 1,
        isActive: m.isActive,
      };
    });
  }

  async create(operatorId: number, dto: { name: string; unit: string; stock?: number; alertThreshold?: number }) {
    const name = String(dto.name || '').trim();
    const unit = String(dto.unit || '').trim();
    if (!name) throw new BizError(ErrorCode.VALIDATION_ERROR, '耗材名称不能为空');
    if (!unit) throw new BizError(ErrorCode.VALIDATION_ERROR, '耗材单位不能为空（如 L / g / 个）');
    if (name.length > 64) throw new BizError(ErrorCode.VALIDATION_ERROR, '名称过长');
    const dup = await this.prisma.material.findFirst({
      where: { name, deletedAt: null },
    });
    if (dup) throw new BizError(ErrorCode.VALIDATION_ERROR, '已存在同名耗材');
    const stock = dec(dto.stock ?? 0);
    const threshold = dec(dto.alertThreshold ?? 0);
    const m = await this.prisma.material.create({
      data: {
        name,
        unit,
        stock,
        alertThreshold: threshold,
        alerted: Number(stock) < Number(threshold) ? 1 : 0,
      },
    });
    if (Number(stock) !== 0) {
      await this.prisma.materialLog.create({
        data: { materialId: m.id, changeAmount: stock, afterAmount: stock, reason: 'restock', operatorId, note: '初始建仓' },
      });
    }
    return { id: m.id };
  }

  async update(id: number, dto: { name?: string; unit?: string; alertThreshold?: number; isActive?: number }) {
    const m = await this.prisma.material.findUnique({ where: { id } });
    if (!m || m.deletedAt) throw new BizError(ErrorCode.VALIDATION_ERROR, '耗材不存在');
    const data: any = {};
    if (dto.name !== undefined) {
      const name = String(dto.name).trim();
      if (!name) throw new BizError(ErrorCode.VALIDATION_ERROR, '耗材名称不能为空');
      data.name = name;
    }
    if (dto.unit !== undefined) {
      const unit = String(dto.unit).trim();
      if (!unit) throw new BizError(ErrorCode.VALIDATION_ERROR, '耗材单位不能为空');
      data.unit = unit;
    }
    if (dto.alertThreshold !== undefined) data.alertThreshold = dec(dto.alertThreshold);
    if (dto.isActive !== undefined) data.isActive = dto.isActive ? 1 : 0;
    await this.prisma.material.update({ where: { id }, data });
    return { ok: true };
  }

  async remove(id: number) {
    const m = await this.prisma.material.findUnique({ where: { id } });
    if (!m || m.deletedAt) throw new BizError(ErrorCode.VALIDATION_ERROR, '耗材不存在');
    // 有配方引用的不允许删，提示先清配方（软删后配方悬空更难排查）
    const used = await this.prisma.productMaterial.count({ where: { materialId: id } });
    if (used > 0) throw new BizError(ErrorCode.VALIDATION_ERROR, `该耗材被 ${used} 个商品的配方使用，请先在商品里移除`);
    await this.prisma.material.update({ where: { id }, data: { deletedAt: new Date(), isActive: 0 } });
    return { ok: true };
  }

  // ---------- 补货 / 手动调整 ----------

  async restock(operatorId: number, id: number, dto: { amount?: number; target?: number; note?: string }) {
    const m = await this.prisma.material.findUnique({ where: { id } });
    if (!m || m.deletedAt) throw new BizError(ErrorCode.VALIDATION_ERROR, '耗材不存在');
    const hasAmount = dto.amount !== undefined && dto.amount !== null;
    const hasTarget = dto.target !== undefined && dto.target !== null;
    if (hasAmount === hasTarget) throw new BizError(ErrorCode.VALIDATION_ERROR, 'amount（增量）和 target（设为目标值）二选一');

    let change: string;
    if (hasAmount) {
      change = dec(dto.amount);
      if (Number(change) === 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '调整量不能为 0');
    } else {
      change = (Number(dec(dto.target)) - num(m.stock)).toFixed(2);
      if (Number(change) === 0) return { ok: true, stock: num(m.stock) };
    }

    const result = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // 条件更新防并发：以读到的旧值为基准做原子增减
      const updated = await tx.material.updateMany({
        where: { id },
        data: { stock: { increment: change } },
      });
      if (updated.count !== 1) throw new BizError(ErrorCode.INTERNAL_SERVER_ERROR);
      const after = await tx.material.findUnique({ where: { id } });
      // 补回警戒线以上 → 重置 alerted，下次跌破可再提醒
      const resetAlerted = num(after.stock) >= num(after.alertThreshold) && after.alerted === 1;
      if (resetAlerted) {
        await tx.material.update({ where: { id }, data: { alerted: 0 } });
      }
      await tx.materialLog.create({
        data: {
          materialId: id,
          changeAmount: change,
          afterAmount: String(num(after.stock).toFixed(2)),
          // 正数=进货（restock），负数=盘亏（manual），按方向记原因便于对账
          reason: Number(change) > 0 ? 'restock' : 'manual',
          operatorId,
          note: dto.note || null,
        },
      });
      return after;
    });
    return { ok: true, stock: num(result.stock), alerting: num(result.stock) < num(result.alertThreshold) };
  }

  async logs(materialId: number | undefined, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = materialId ? { materialId } : {};
    const [list, total] = await Promise.all([
      this.prisma.materialLog.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.materialLog.count({ where }),
    ]);
    // 无 relation，手工联查耗材名称/单位
    const mids = [...new Set(list.map((l: any) => l.materialId))];
    const mats = mids.length
      ? await this.prisma.material.findMany({ where: { id: { in: mids } }, select: { id: true, name: true, unit: true } })
      : [];
    const matById = new Map<number, any>(mats.map((m: any) => [m.id, m]));
    return {
      list: list.map((l: any) => ({
        id: l.id,
        materialId: l.materialId,
        materialName: matById.get(l.materialId)?.name || '',
        unit: matById.get(l.materialId)?.unit || '',
        changeAmount: num(l.changeAmount),
        afterAmount: num(l.afterAmount),
        reason: l.reason,
        orderId: l.orderId,
        note: l.note,
        createdAt: l.createdAt,
      })),
      total,
      page,
      pageSize,
      hasMore: page * pageSize < total,
    };
  }

  // ---------- 配方 ----------

  async getProductRecipe(productId: number) {
    const rows = await this.prisma.productMaterial.findMany({
      where: { productId },
    });
    if (!rows.length) return [];
    const mids = [...new Set(rows.map((r: any) => r.materialId))];
    const mats = await this.prisma.material.findMany({
      where: { id: { in: mids } },
      select: { id: true, name: true, unit: true },
    });
    const matById = new Map<number, any>(mats.map((m: any) => [m.id, m]));
    return rows.map((r: any) => ({
      materialId: r.materialId,
      name: matById.get(r.materialId)?.name || '',
      unit: matById.get(r.materialId)?.unit || '',
      qtyPerUnit: num(r.qtyPerUnit),
      // 0=所有场景 1=仅外带(包装)；老数据无此列按 0（原料）
      scene: r.scene == null ? 0 : Number(r.scene),
      // 0=所有温度 1=仅热 2=仅冰；老数据无此列按 0（基础量）
      temp: r.temp == null ? 0 : Number(r.temp),
    }));
  }

  async saveProductRecipe(productId: number, items: { materialId: number; qtyPerUnit: number; scene?: number; temp?: number }[]) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product) throw new BizError(ErrorCode.VALIDATION_ERROR, '商品不存在');
    // 商品支持的温度范围：0=不分冰热(只能配基础量) 1=只有冰 2=冰热都有 3=只有热
    const opt = Number(product.tempOption) || 0;
    const clean = (items || [])
      .filter((it) => Number(it.materialId) > 0 && Number(it.qtyPerUnit) > 0)
      .map((it) => ({
        materialId: Math.floor(Number(it.materialId)),
        qtyPerUnit: dec(it.qtyPerUnit),
        // scene 只认 0/1，其余一律归 0（原料）
        scene: Number(it.scene) === 1 ? 1 : 0,
        // temp 只认 0/1/2，其余一律归 0（所有温度）
        temp: [1, 2].includes(Number(it.temp)) ? Number(it.temp) : 0,
      }));
    // 温度维度必须落在商品能力内：否则配了「仅热」的料永远命不中，是静默失效
    const allowTemp = opt === 2 ? [0, 1, 2] : opt === 1 ? [0, 2] : opt === 3 ? [0, 1] : [0];
    if (clean.some((it) => !allowTemp.includes(it.temp))) {
      throw new BizError(
        ErrorCode.VALIDATION_ERROR,
        opt === 0
          ? '该商品未开启冰热选项，配方只能配「所有温度」'
          : opt === 1
            ? '该商品只有冰，配方不能配「仅热」'
            : opt === 3
              ? '该商品只有热，配方不能配「仅冰」'
              : '温度维度只能是 所有温度/仅热/仅冰',
      );
    }
    // 同一(耗材,场景,温度)只能一行：叠加靠不同温度行，重复行会重复扣料
    const seen = new Set<string>();
    for (const it of clean) {
      const k = `${it.materialId}|${it.scene}|${it.temp}`;
      if (seen.has(k)) {
        throw new BizError(ErrorCode.VALIDATION_ERROR, '同一耗材在相同场景和温度下只能配一行（多出的量请写在同一行）');
      }
      seen.add(k);
    }
    // 校验耗材都存在且未删
    if (clean.length) {
      const ids = [...new Set(clean.map((it) => it.materialId))];
      const found = await this.prisma.material.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: { id: true },
      });
      if (found.length !== ids.length) throw new BizError(ErrorCode.VALIDATION_ERROR, '有耗材不存在或已停用');
    }
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.productMaterial.deleteMany({ where: { productId } });
      if (clean.length) {
        await tx.productMaterial.createMany({
          data: clean.map((it) => ({
            productId,
            materialId: it.materialId,
            qtyPerUnit: it.qtyPerUnit,
            scene: it.scene,
            temp: it.temp,
          })),
        });
      }
    });
    return { ok: true, count: clean.length };
  }

  /** 按订单汇总每种耗材的总用量（扣料与回补共用同一口径，防止两边算得不一致）。
   *  分组键是「商品 + 温度」：同一商品的热单与冰单要分开算，冰款才能多扣。
   *  配方行 temp=0 对任何温度都生效（基础量），temp=1/2 只对同位订单项生效（增量）。
   *  历史订单 temp=0（迁移默认值），只命中 temp=0 的配方行 —— 与迁移前口径逐笔一致。 */
  private async computeNeedForOrder(order: {
    serveType: number | null;
    items: { productId: number; qty: number; temp?: number | null }[];
  }): Promise<Map<number, number>> {
    const need = new Map<number, number>();
    const pids = [...new Set((order.items || []).map((it) => it.productId).filter(Boolean))];
    if (!pids.length) return need;

    // 消费方式：堂食才不扣包装（与 resolveServeType 的“打包”兜底一致）
    const takeaway = order.serveType == null ? true : isTakeaway(order.serveType);
    const recipes = await this.prisma.productMaterial.findMany({ where: { productId: { in: pids } } });

    const qtyByProductTemp = new Map<string, { productId: number; temp: number; qty: number }>();
    for (const it of order.items || []) {
      if (!it.productId) continue;
      const temp = Number(it.temp) || 0;
      const k = `${it.productId}|${temp}`;
      const row = qtyByProductTemp.get(k);
      if (row) row.qty += it.qty || 0;
      else qtyByProductTemp.set(k, { productId: it.productId, temp, qty: it.qty || 0 });
    }

    for (const r of recipes) {
      // 仅外带(包装)的配方行：堂食单不计入（不耗包装）；打包/外卖计入
      if (Number(r.scene) === 1 && !takeaway) continue;
      const rTemp = Number(r.temp) || 0;
      for (const g of qtyByProductTemp.values()) {
        if (g.productId !== r.productId || g.qty <= 0) continue;
        if (rTemp !== 0 && rTemp !== g.temp) continue; // 0=所有温度；否则必须与订单项温度一致
        need.set(r.materialId, (need.get(r.materialId) || 0) + num(r.qtyPerUnit) * g.qty);
      }
    }
    return need;
  }

  // ---------- 订单扣料（支付成功后调用，幂等） ----------

  /**
   * 按订单扣耗材。幂等：materialSettled 0→1 抢占必须是事务内第一条语句，
   * 抢不到说明已扣过，直接返回（防回调重放 / 定时任务重试重复扣）。
   * 库存不足照扣成负数（不拒单），跌破警戒线触发告急。
   */
  async deductForOrder(orderId: number): Promise<{ ok: boolean; skipped?: boolean }> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: { select: { productId: true, qty: true, temp: true } } },
    });
    if (!order) return { ok: false };

    // 汇总每种耗材的总消耗量（按商品+温度分组，扣料与回补同一口径）
    const need = await this.computeNeedForOrder(order);
    if (!need.size) {
      // 没有配方：也要走抢占式置标记，避免「置标记后刚好有人保存了配方」的窗口漏扣
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const claimed = await tx.order.updateMany({
          where: { id: orderId, materialSettled: 0 },
          data: { materialSettled: 1 },
        });
        if (claimed.count !== 1) return; // 已被别的请求处理，不重复置
      });
      return { ok: true };
    }

    const alerts: { name: string; stock: number; threshold: number; unit: string }[] = [];
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // 幂等抢占：事务内第一条（见方案 3.2）
      const claimed = await tx.order.updateMany({
        where: { id: orderId, materialSettled: 0 },
        data: { materialSettled: 1 },
      });
      if (claimed.count !== 1) return;

      for (const [materialId, amount] of need) {
        const m = await tx.material.findUnique({ where: { id: materialId } });
        if (!m || m.deletedAt) continue; // 耗材被删：跳过不报错（配方清理不实时）
        // 原子扣减（不拒单，可扣成负数）；扣后重读真实值写流水，防并发覆盖记错账
        const updated = await tx.material.updateMany({
          where: { id: materialId },
          data: { stock: { decrement: amount.toFixed(2) } },
        });
        if (updated.count !== 1) continue;
        const after = await tx.material.findUnique({ where: { id: materialId } });
        const newStock = num(after.stock);
        await tx.materialLog.create({
          data: {
            materialId,
            changeAmount: (-amount).toFixed(2),
            afterAmount: newStock.toFixed(2),
            reason: 'order-deduct',
            orderId,
          },
        });
        // 跌破警戒线且未提醒过 → 记告急（条件置位防并发重复告警；通知在事务提交后发，失败不影响扣料）
        if (newStock < num(m.alertThreshold)) {
          const alertClaimed = await tx.material.updateMany({
            where: { id: materialId, alerted: 0 },
            data: { alerted: 1 },
          });
          if (alertClaimed.count === 1) {
            alerts.push({ name: m.name, stock: newStock, threshold: num(m.alertThreshold), unit: m.unit });
          }
        }
      }
    });

    // 事务提交后发告急通知（失败不抛，扣料已生效）；店主只查一次复用
    if (alerts.length) {
      let keeperId: number | null = null;
      try {
        const shopKeeper = await this.prisma.user.findFirst({ where: { role: 2 }, select: { id: true } });
        keeperId = shopKeeper?.id ?? null;
      } catch {}
      for (const a of alerts) {
        if (!keeperId) break;
        try {
          await this.prisma.notification.create({
            data: {
              userId: keeperId,
              type: 4,
              title: '耗材告急',
              content: `「${a.name}」只剩 ${a.stock.toFixed(2)}${a.unit}（警戒线 ${a.threshold.toFixed(2)}${a.unit}），请尽快补货`,
              link: '/materials',
            },
          });
        } catch {}
      }
    }
    return { ok: true };
  }

  /** 按订单回补耗材（人工退款、货未交付场景）：与 deductForOrder 同口径汇总，幂等门闣 materialRefunded 0→1。
   *  假设与商品 refund-restore 一致：待取即未制作，极端情况（做了没交付）会多回补，属可接受估值误差。 */
  async restoreForOrder(orderId: number): Promise<void> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: { select: { productId: true, qty: true, temp: true } } },
    });
    if (!order) return;
    // 与 deductForOrder 共用同一汇总函数：回补量必须与扣除量逐笔相等
    const need = await this.computeNeedForOrder(order);
    if (!need.size) {
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        await tx.order.updateMany({ where: { id: orderId, materialRefunded: 0 }, data: { materialRefunded: 1 } });
      });
      return;
    }

    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // 幂等抢占：事务内第一条，抢不到说明已回补过
      const claimed = await tx.order.updateMany({
        where: { id: orderId, materialRefunded: 0 },
        data: { materialRefunded: 1 },
      });
      if (claimed.count !== 1) return;
      for (const [materialId, amount] of need) {
        const m = await tx.material.findUnique({ where: { id: materialId } });
        if (!m || m.deletedAt) continue;
        const updated = await tx.material.updateMany({
          where: { id: materialId },
          data: { stock: { increment: amount.toFixed(2) } },
        });
        if (updated.count !== 1) continue;
        const after = await tx.material.findUnique({ where: { id: materialId } });
        await tx.materialLog.create({
          data: {
            materialId,
            changeAmount: amount.toFixed(2),
            afterAmount: num(after.stock).toFixed(2),
            reason: 'refund-restore',
            orderId,
            note: '人工退款回补',
          },
        });
      }
    });
  }
}
