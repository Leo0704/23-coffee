// 从 order.service.ts 拆出的纯函数/共享工具：不做状态、只依赖入参（或显式传入 prisma）。
// 拆分原则：create/支付/取消/查询四块都要用的东西放这里，避免子服务互相纠缠。

import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { isAdmin } from '../../common/utils/permission';

/** 店主或管理员校验：非店主非管理员直接拒绝，防止调用方忽略返回值导致越权放行 */
export async function isOwnerOrAdmin(prisma: PrismaService, userId: number, shopId: number): Promise<boolean> {
  const shop = await prisma.shop.findUnique({ where: { id: shopId } });
  if (!shop) throw new BizError(ErrorCode.PERMISSION_DENIED);
  if (shop.bakerId === userId) return true;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!isAdmin(user)) throw new BizError(ErrorCode.PERMISSION_DENIED);
  return true;
}

/** 日期字符串 → UTC 日历日 0 点（@db.Date 的存库口径） */
export function utcDate(dateStr: string): Date {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** "HH:mm" → mysql TIME 口径的 Date（1970 UTC 基准） */
export function toTime(s: string): Date {
  const [h, m] = s.split(':').map(Number);
  return new Date(Date.UTC(1970, 0, 1, h, m, 0));
}

/** 预约只认小分类「需提前预约」。库存空不是预约。 */
export function isPreorderProduct(p: any): boolean {
  return p?.categoryRel?.preorder === 1 || p?.preorder === 1;
}

import { SERVE } from '../../common/utils/serve';

/** 消费方式归一：serveType 缺失时按 deliveryType 推断，仍缺则默认打包（避免漏扣包装耗材）
 *  - deliveryType=2(配送) 且没给 serveType → 外卖(3)
 *  - 其余 → 打包(2) */
export function resolveServeType(dto: any): number {
  const s = Number(dto?.serveType);
  if (s === SERVE.DINE || s === SERVE.PACK || s === SERVE.DELIVERY) return s;
  if (Number(dto?.deliveryType) === 2) return SERVE.DELIVERY;
  return SERVE.PACK;
}

// 一天内“HH:mm”与分钟数互转（避免 Date/时区坑）
export function hhmmToMin(s: string): number {
  const [h, m] = (s || '').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export function minToHHmm(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// 把 mysql TIME（可能是 Date/ISO/HH:mm）统一成 "HH:mm"；空返回 ''
export function fmtHHmm(v: any): string {
  if (!v) return '';
  // Prisma 把 TIME 列读成 1970 基准的 Date，其 UTC 时刻即存库时刻，toISOString 更稳
  const s = v instanceof Date ? v.toISOString() : String(v);
  const m = s.match(/(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : '';
}

/** 给订单对象补充 _pickupStart/_pickupEnd 展示字段（列表/详情共用） */
export function decoratePickup(o: any): any {
  if (o && o.pickupTimeStart != null) o._pickupStart = fmtHHmm(o.pickupTimeStart);
  if (o && o.pickupTimeEnd != null) o._pickupEnd = fmtHHmm(o.pickupTimeEnd);
  return o;
}
