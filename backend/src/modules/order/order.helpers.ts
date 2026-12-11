// 从 order.service.ts 拆出的纯函数/共享工具：不做状态、只依赖入参（或显式传入 prisma）。
// 拆分原则：create/支付/取消/查询四块都要用的东西放这里，避免子服务互相纠缠。

import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { isAdmin } from '../../common/utils/permission';
import { beijingNowParts } from '../../common/utils/beijing-time';
import { genPickupCode } from '../../common/utils/id';

/** 店主或管理员校验：非店主非管理员直接拒绝，防止调用方忽略返回值导致越权放行 */
export async function isOwnerOrAdmin(prisma: PrismaService, userId: number, shopId: number): Promise<boolean> {
  const shop = await prisma.shop.findUnique({ where: { id: shopId } });
  if (!shop) throw new BizError(ErrorCode.PERMISSION_DENIED);
  if (shop.bakerId === userId) return true;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!isAdmin(user)) throw new BizError(ErrorCode.PERMISSION_DENIED);
  return true;
}

/** 生成当天不重号的取餐码（配送单不发码）。纯随机码在同店同日会撞号（店员可能拿错袋），
 *  发码前按「同店 + 取餐日」查占用，撞了就换下一个；查 20 次都撞才返回最后一个随机码（概率极低，不阻塞支付）。
 *  db 可传 tx（事务内发码）或 prisma；两条并发支付仍可能同时查到空并选同码——概率远低于纯随机且窗口毫秒级，不做全集唯一约束。 */
export async function genUniquePickupCode(db: any, shopId: number, pickupDate: any, deliveryType: number): Promise<string> {
  if (Number(deliveryType) === 2) return '';
  if (!db?.order?.findFirst) return genPickupCode(); // 无查库能力的调用方（单测桩等）退回纯随机，不阻塞主链
  const day = pickupDate ? new Date(pickupDate).toISOString().slice(0, 10) : beijingNowParts().dateStr;
  const dayStart = new Date(`${day}T00:00:00.000Z`);
  let last = genPickupCode();
  for (let i = 0; i < 20; i++) {
    last = genPickupCode();
    const exists = await db.order.findFirst({
      where: { shopId, pickupDate: dayStart, pickupCode: last, deletedAt: null },
      select: { id: true },
    });
    if (!exists) return last;
  }
  return last;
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

import { SERVE } from '../../common/utils/serve';

// 预约不是商品属性、是订单属性：取货日在今天之后才叫预约（见下单处的 isFuturePickup 判断）。
// 商品级 preorder 历史列已下线，不再参与任何校验/扣库存；蛋糕类走仅联系定制（contactOnly）。

/** 消费方式归一：serveType 缺失时按 deliveryType 推断，仍缺则默认打包（订单展示/统计口径统一）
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

// 星期供应预约截止：店铺字段 shops.weekday_cutoff（HH:mm），空/非法按 18:00 兜底
// 大白话：周二取的甜品，最晚必须在周一 18:00 前下单；截止后只能订今天取货（当天单不受截止限制，仍可在线下单）。
export const DEFAULT_WEEKDAY_CUTOFF = '18:00';
export function weekdayCutoffHHmm(v?: string | null): string {
  const m = /^([01]\d|2[0-3]):[0-5]\d$/.exec(String(v || '').trim());
  return m ? String(v).trim() : DEFAULT_WEEKDAY_CUTOFF;
}
/**
 * 星期品未来取货单此刻是否还能下（预约窗是否还开着）。
 * 当天取货（diff<=0）不算预约、恒开；未来取货须 now < (取货日-1天) 的截止时刻（北京口径）。
 * 纯函数（now 传入）供单测钉死边界，不读系统时钟。
 */
export function isWeekdayPreorderOpen(pickupDateStr: string, now: Date, cutoffHHmm?: string | null): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(pickupDateStr || '').slice(0, 10));
  if (!m) return true; // 日期不合法交给既有日期窗校验报错，这里不重复拦
  const yy = Number(m[1]);
  const mo = Number(m[2]);
  const dd = Number(m[3]);
  const p = beijingNowParts(now);
  const pickupUtc = Date.UTC(yy, mo - 1, dd);
  const todayUtc = Date.UTC(p.year, p.month - 1, p.day);
  const diff = Math.round((pickupUtc - todayUtc) / 86400000);
  if (diff <= 0) return true;
  // 截止日 = 取货日-1天；与今天比：早于截止日恒开，晚于恒关，同一天看时刻
  const deadlineUtc = pickupUtc - 86400000;
  if (todayUtc < deadlineUtc) return true;
  if (todayUtc > deadlineUtc) return false;
  return p.minuteOfDay < hhmmToMin(weekdayCutoffHHmm(cutoffHHmm));
}

/** 给订单对象补充 _pickupStart/_pickupEnd 展示字段（列表/详情共用） */
export function decoratePickup(o: any): any {
  if (o && o.pickupTimeStart != null) o._pickupStart = fmtHHmm(o.pickupTimeStart);
  if (o && o.pickupTimeEnd != null) o._pickupEnd = fmtHHmm(o.pickupTimeEnd);
  return o;
}
