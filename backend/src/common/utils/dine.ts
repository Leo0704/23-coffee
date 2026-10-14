// 堂食桌号：扫桌码下单时，把「几号桌」跟着订单一起存下来。
// 为什么不是自由文本：备注里写「3号桌」系统认不出——没法按桌筛单、没法查「这桌点了什么」。
// 桌号必须是可校验的整数，且落库前就要拒绝不存在的桌号（否则店主看到 99 号桌会以为是系统坏了）。

import { BizError } from '../exceptions/biz-error.exception';
import { ErrorCode } from '../enums/error-code.enum';

/** 允许的最大桌号：小程序码 scene 传参、后台建码数量共用同一上限，避免几处各写一个数 */
export const MAX_TABLE_NO = 999;

/**
 * 归一 + 校验桌号。三种输入：
 *  - undefined / null / ''（顾客没扫码、或从首页自己进来的）→ null，按旧行为下单
 *  - 非法（0、负数、小数、超上限、"abc"）→ 抛 VALIDATION_ERROR
 *  - 合法整数 → 返回该整数
 *
 * 桌数 tableCount 为 0（店铺没启用桌码）时一律拒绝：桌码只在 tableCount>0 时才生成得出来，
 * 所以此时收到桌号，只可能是扫了别家店的码或店主撤了桌数后残留的旧码——
 * 放行会把一个“店里不存在的桌号”记进订单，店主看到会莫名。
 * 只要填了桌数，超出也是明确错误——宁可在下单前拒绝，也不要产生一张店主找不到的桌单。
 */
export function normalizeTableNo(raw: unknown, tableCount: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_TABLE_NO) {
    throw new BizError(ErrorCode.VALIDATION_ERROR, `桌号无效（应为 1-${MAX_TABLE_NO} 的整数）`);
  }
  const count = Number(tableCount);
  if (!Number.isInteger(count) || count <= 0) {
    throw new BizError(ErrorCode.VALIDATION_ERROR, '本店暂未启用扫码点单，请直接点单');
  }
  if (n > count) {
    throw new BizError(ErrorCode.VALIDATION_ERROR, `本店只有 ${count} 张桌，没有 ${n} 号桌`);
  }
  return n;
}