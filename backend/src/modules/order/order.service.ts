// 订单门面：查询（list/detail/groupDetail）、状态流转（changeStatus）、打烊自动完成。
// P1 重构后 create/pay/cancel 各域拆至 order-create/order-pay/order-cancel.service.ts，
// 本类保留原方法名作为唯一对外入口（controller/shop/job/admin 注入的都是它，调用方零改动）。

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { QueueService } from '../../common/queue/queue.service';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { maskPhone } from '../../common/utils/crypto';
import { beijingNowParts, beijingYmd, hhmmOfUtcTime } from '../../common/utils/beijing-time';
import { decoratePickup, fmtHHmm, isOwnerOrAdmin } from './order.helpers';
import { OrderCreateService } from './order-create.service';
import { OrderPayService } from './order-pay.service';
import { OrderCancelService } from './order-cancel.service';

@Injectable()
export class OrderService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private queue: QueueService,
    private createSvc: OrderCreateService,
    private paySvc: OrderPayService,
    private cancelSvc: OrderCancelService,
  ) {}

  // ── 下单域（委托 order-create）────────────────────────
  preview(userId: number, dto: any, opts?: { skipMemberBenefits?: boolean; skipShopCheck?: boolean }) {
    return this.createSvc.preview(userId, dto, opts);
  }
  previewGroup(userId: number, dto: any) {
    return this.createSvc.previewGroup(userId, dto);
  }
  create(userId: number, dto: any, opts?: { paidByAdmin?: boolean; customerId?: number; silentCreate?: boolean; holdUnpaid?: boolean; skipMemberBenefits?: boolean; skipShopCheck?: boolean }) {
    return this.createSvc.create(userId, dto, opts);
  }
  createGroup(userId: number, dto: any) {
    return this.createSvc.createGroup(userId, dto, {
      cancelSubForRollback: (oid) => this.cancelSvc.cancelSubForRollback(oid),
      activateGroupAsPaid: (gid, pm, tradeNo) => this.paySvc.activateGroupAsPaid(gid, pm, tradeNo),
    });
  }

  // ── 支付域（委托 order-pay）──────────────────────────
  pay(userId: number, id: number) {
    return this.paySvc.pay(userId, id);
  }
  payWithBalance(userId: number, id: number) {
    return this.paySvc.payWithBalance(userId, id);
  }
  payGroup(userId: number, groupId: number) {
    return this.paySvc.payGroup(userId, groupId);
  }
  payGroupWithBalance(userId: number, groupId: number) {
    return this.paySvc.payGroupWithBalance(userId, groupId);
  }
  confirmCashCollect(userId: number, id: number) {
    return this.paySvc.confirmCashCollect(userId, id);
  }

  // ── 取消域（委托 order-cancel）────────────────────────
  cancel(userId: number, id: number, reason?: string) {
    return this.cancelSvc.cancel(userId, id, reason);
  }
  cancelGroup(userId: number, groupId: number, log?: { operatorType: number; operatorId?: number; note: string }) {
    return this.cancelSvc.cancelGroup(userId, groupId, log);
  }
  cancelByAdmin(operatorId: number, orderId: number, reason?: string) {
    return this.cancelSvc.cancelByAdmin(operatorId, orderId, reason);
  }
  cancelGroupByAdmin(groupId: number, operatorId: number, reason?: string) {
    return this.cancelSvc.cancelGroupByAdmin(groupId, operatorId, reason);
  }
  autoCancelExpiredGroups(): Promise<number> {
    return this.cancelSvc.autoCancelExpiredGroups();
  }
  releaseUnpaidSideEffects(
    order: any,
    items: { productId: number; qty: number }[],
    reason: 'cancel-restore' | 'timeout-restore',
    tx?: Prisma.TransactionClient,
  ) {
    return this.cancelSvc.releaseUnpaidSideEffects(order, items, reason, tx);
  }
  cancelUnpaidAtomically(
    order: any,
    reason: 'cancel-restore' | 'timeout-restore',
    log: { operatorType: number; operatorId?: number; note: string },
  ): Promise<boolean> {
    return this.cancelSvc.cancelUnpaidAtomically(order, reason, log);
  }
  canCancelUnpaid(order: any): Promise<boolean> {
    return this.cancelSvc.canCancelUnpaid(order);
  }
  // ── 查询/状态流转（本文件保留）───────────────────────
  async list(userId: number, status?: string, page = 1, pageSize = 20, excludeGroupIds: number[] = []) {
    // 分页参数钳制：页码最小 1、每页最多 100，防拖垮数据库
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = { userId, deletedAt: null };
    if (status) {
      // 支持逗号分隔多状态：当前枚举 1待付款/2已付款/8已完成/10已取消，可逗号组合如 "2,8"
      const arr = status.split(',').map((s) => Number(s)).filter((n) => Number.isInteger(n));
      if (arr.length) where.status = { in: arr };
    }
    // 客户端翻页时排除“已在前面页整组展示过”的组合单子单，防跨页重复折叠
    const ex = excludeGroupIds.filter((n) => Number.isInteger(n));
    const rowsWhere: any = { ...where };
    if (ex.length) rowsWhere.OR = [{ groupId: null }, { groupId: { notIn: ex } }];
    const [rows, total] = await Promise.all([
      this.prisma.order.findMany({
        where: rowsWhere,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { items: true, shop: true },
      }),
      this.prisma.order.count({ where: rowsWhere }),
    ]);
    // 混合单合并展示：同 groupId 的子单折叠成一个“组合条目”，展示合计+各子单摘要
    const groups = new Map<number, any[]>();
    const singles: any[] = [];
    for (const o of rows) {
      if (o.groupId) {
        if (!groups.has(o.groupId)) groups.set(o.groupId, []);
        groups.get(o.groupId)!.push(o);
      } else singles.push(o);
    }
    // 组整组展示：某组子单横跨分页边界时，把该组全部子单取全（防止只显示一半）。
    // 这里**不再按 status 过滤**：过滤会把“部分完成”的组截成只剩已完成子单，
    // 顾客看到的 _subCount 和子单列表都会少，状态也会误导。筛选哪组由上面的 rows 决定，
    // 展开时一律给全量。
    for (const gid of groups.keys()) {
      const full = await this.prisma.order.findMany({
        where: { userId, deletedAt: null, groupId: gid },
        orderBy: { id: 'asc' },
      });
      if (full.length) groups.set(gid, full);
    }
    const groupIds = [...groups.keys()];
    const groupMeta = groupIds.length
      ? await this.prisma.orderGroup.findMany({
          where: { id: { in: groupIds }, userId },
          select: { id: true, groupNo: true, status: true, finalAmount: true, createdAt: true },
        })
      : [];
    const metaById = new Map<number, any>(groupMeta.map((g: any) => [g.id, g]));
    const merged: any[] = singles.map((o: any) => decoratePickup(o));
    for (const [gid, subs] of groups) {
      const meta = metaById.get(gid);
      if (!meta) { // 组不存在（异常）：子单各自成行兜底
        merged.push(...subs.map((o: any) => decoratePickup(o)));
        continue;
      }
      // 组状态以组自身 orderGroup.status 为权威（组有独立生命周期：待付1/已付2/取消10），
      // 不能靠子单折叠：整组取消后子单全为 10，旧折叠逻辑会把它误算成“已付款(2)”
      const groupStatus = meta.status ?? 2;
      // 组状态只表示付款/取消；全部子单都已完成时，列表上应显示“已完成”而不是永远“已付款”。
      const allDone = subs.length > 0 && subs.every((s: any) => Number(s.status) === 8);
      const displayStatus = groupStatus === 2 && allDone ? 8 : groupStatus;
      const totalFinal = subs.reduce((s2: number, x: any) => s2 + (x.finalAmount || 0), 0);
      merged.push({
        id: -gid, // 负 id 标记为“组合条目”，前端据此点进组详情
        orderNo: meta.groupNo,
        userId,
        shopId: subs[0]?.shopId,
        status: displayStatus,
        deliveryType: subs[0]?.deliveryType,
        serveType: subs[0]?.serveType,
        finalAmount: meta.finalAmount || totalFinal,
        createdAt: meta.createdAt || subs[0]?.createdAt,
        pickupDate: null,
        _isGroup: true,
        _groupId: gid,
        _subCount: subs.length,
        _subs: subs.map((s: any) => ({
          id: s.id,
          orderNo: s.orderNo,
          status: s.status,
          finalAmount: s.finalAmount,
          _date: String(s.pickupDate || '').slice(0, 10),
          _time: fmtHHmm(s.pickupTimeStart),
        })),
        items: [{ productSnapshot: { name: `${subs.length} 件商品 · 分开交付` } }],
      });
    }
    // 排序：合并条目保持其在原列表位置（按 createdAt desc）
    merged.sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return {
      list: merged,
      total,
      page,
      pageSize,
      hasMore: page * pageSize < total,
    };
  }

  /** 组合单详情：返回组头 + 组内全部子单（各自完整字段） */
  async groupDetail(userId: number, groupId: number) {
    const g = await this.prisma.orderGroup.findUnique({ where: { id: groupId } });
    if (!g || g.userId !== userId) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    const subs = await this.prisma.order.findMany({
      where: { groupId: g.id, deletedAt: null },
      include: { items: true },
      orderBy: { id: 'asc' },
    });
    return {
      groupId: g.id,
      groupNo: g.groupNo,
      status: g.status,
      finalAmount: g.finalAmount,
      createdAt: g.createdAt,
      orders: subs.map((o: any) => decoratePickup(o)),
    };
  }

  async detail(userId: number, id: number) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: true,
        shop: true,
        statusLogs: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!order) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (order.userId !== userId) {
      await isOwnerOrAdmin(this.prisma, userId, order.shopId);
    }
    if (order.addressSnapshot) {
      const snap = order.addressSnapshot;
      if (snap && typeof snap === 'object' && !Array.isArray(snap)) {
        const rec = snap as { phone?: unknown };
        if (rec.phone) rec.phone = maskPhone(String(rec.phone));
      }
    }
    return decoratePickup(order);
  }

  async changeStatus(userId: number, id: number, newStatus: number, note?: string) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    await isOwnerOrAdmin(this.prisma, userId, order.shopId);
    // 组唯一状态源：组子单的付款(2)/取消(10)必须由整组统一抛转（OrderGroup.status 是唯一事实来源），
    // 子单只能走自己的履约退化 2→8。这里显式拦一道，而不是靠下面白名单“恰好没列”来隐式保证：
    // 以后有人往白名单里加 1→2 / 2→10，组子单就会把整组金额与状态扯开——这句先报错。
    if (order.groupId && newStatus !== 8) throw new BizError(ErrorCode.ORDER_STATUS_INVALID, '组合单子单支付/取消由整组统一管理');
    // ── 状态机（全量跃迁对照表，2026-09 店主拍板：已付款不取消——实时打单）──
    //   1 待付款 → 2 已付款   支付回调（payment.settleWxTransaction，条件更新门闩，不在这条链路）
    //   1 待付款 → 10 已取消  超时/用户取消（order-cancel.service，未打单，回补库存）
    //   2 已付款 → 8 已完成   店主标记/打烊自动完成（↓白名单，唯一手工跃迁入口）
    // 其它一律 ORDER_STATUS_INVALID。退款功能已下线，不存在 2→10 的退款路径。
    // 加新跃迁先改这张表并在上方补注释，不要在别处悄悄加。
    const allowed: Record<number, number[]> = {
      2: [8],
    };
    if (!allowed[order.status] || !allowed[order.status].includes(newStatus)) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    // 条件更新做门闩（where 里带上刚预读到的状态）：预读与写入之间隔着一次往返，
    // 期间状态可能被其他路径改动（如打烊自动完成），无条件 update 会写下 fromStatus=2→8 的假日志。
    const moved = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const r = await tx.order.updateMany({
        where: { id: order.id, status: order.status },
        data: { status: newStatus, completedAt: newStatus === 8 ? new Date() : undefined },
      });
      if (r.count !== 1) return false;
      await tx.orderStatusLog.create({
        data: { orderId: order.id, fromStatus: order.status, toStatus: newStatus, operatorType: 3, operatorId: userId, note },
      });
      return true;
    });
    if (!moved) throw new BizError(ErrorCode.ORDER_STATUS_INVALID); // 状态已被并发改动，拒绝这次跃迁
    if (newStatus === 8) this.queue.enqueueNotify({ type: 'order-completed', orderId: order.id });
    return { ok: true };
  }

  /** 打烊后：当天现做单（无预约商品）自动已完成。预约单要店主点完成。 */
  async completeMadeNowAtClose() {
    const shops = await this.prisma.shop.findMany();
    const now = new Date();
    const ymd = beijingYmd(now);
    const parts = beijingNowParts(now);
    const nowMin = parts.minuteOfDay;
    const dateStr = parts.dateStr;
    const todayStart = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day));
    let n = 0;
    for (const shop of shops) {
      // TIME 列读回为 UTC 基准 Date，必须用 toISOString 口径（本地串抠时间会错 8 小时）
      const closeRaw = hhmmOfUtcTime(shop.pickupEnd) || '20:00';
      const [ch, cm] = closeRaw.split(':').map(Number);
      const closeMin = ch * 60 + cm;
      if (nowMin < closeMin) continue;
      const key = `order:autoclose:${shop.id}:${dateStr}`;
      const nx = await this.redis.raw.set(key, '1', 'EX', 36 * 3600, 'NX');
      if (!nx) continue;
      const orders = await this.prisma.order.findMany({
        where: { shopId: shop.id, pickupDate: todayStart, status: 2 },
        include: { items: { select: { productId: true } } },
      });
      for (const o of orders) {
        const pids = [...new Set((o.items || []).map((it: any) => it.productId).filter(Boolean))];
        if (!pids.length) continue;
        const prods = await this.prisma.product.findMany({
          where: { id: { in: pids } },
          select: { categoryRel: { select: { preorder: true } } },
        });
        if (prods.some((p: any) => p.categoryRel?.preorder === 1)) continue;
        // 只对「仍是已付款」的单生效：预读到写入之间若状态已被其他路径改动，
        // 这次自动完成不应覆盖。抢不到就跳过这张单（下轮打烊不再会碰到它）。
        const done = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
          const r = await tx.order.updateMany({
            where: { id: o.id, status: 2 },
            data: { status: 8, completedAt: new Date() },
          });
          if (r.count !== 1) return false;
          await tx.orderStatusLog.create({
            data: { orderId: o.id, fromStatus: o.status, toStatus: 8, operatorType: 1, note: '打烊自动完成（现做）' },
          });
          return true;
        });
        if (!done) continue;
        this.queue.enqueueNotify({ type: 'order-completed', orderId: o.id });
        n += 1;
      }
    }
    return n;
  }
}
