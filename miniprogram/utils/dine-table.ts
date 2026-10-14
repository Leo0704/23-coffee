// 桌号上下文：顾客扫了「N 号桌」的码之后，这桌号要一路跟到下单。
//
// 为什么用「带过期的本地存储」而不是全局变量：
//  1) 扫码 → 菜单 → 商品详情 → 结算页 是 4 个页面，全局变量在小程序被杀进程后丢，
//     而顾客中途接个电话回来是很常见的场景；
//  2) 但也不能永久记住——今天在 3 号桌点过，明天在家点外卖（或干脆来自取），
//     如果桌号还留着，订单会莫名其妙挂到 3 号桌，店主按桌找不到人。
//     所以给 4 小时有效期：一顿饭的时间足够，跨天必然失效。
//
// 为什么下单时要校验 shopId：顾客可能今天在 A 店扫码，改天去了 B 店自己点单，
// 两店的桌号不能串（A 店的 3 号桌 ≠ B 店的 3 号桌）。

const KEY = 'dine:table';
const TTL_MS = 4 * 60 * 60 * 1000;

export type DineTableCtx = { shopId: number; tableNo: number; exp: number };

/** 记下「在 shopId 店的 tableNo 号桌」 */
export function setDineTable(shopId: number, tableNo: number) {
  const ctx: DineTableCtx = { shopId: Number(shopId), tableNo: Number(tableNo), exp: Date.now() + TTL_MS };
  try { wx.setStorageSync(KEY, ctx); } catch (e) { /* 存储写满等异常不该挡住点单 */ }
}

/** 清掉当前桌号：店主撤了桌/改小桌数后，本地缓存的桌号已无效，不能再带下去 */
export function clearDineTable() {
  try { wx.removeStorageSync(KEY); } catch (e) { /* 清不掉也不该抛错挡住点单 */ }
}

/** 取当前桌号；过期、或不属于这家店 → 返回 0（等于没扫码） */
export function getDineTable(shopId: number): number {
  try {
    const ctx: DineTableCtx = wx.getStorageSync(KEY);
    if (!ctx || !ctx.tableNo) return 0;
    if (Number(ctx.shopId) !== Number(shopId)) return 0;
    if (!ctx.exp || Date.now() > Number(ctx.exp)) return 0;
    return Number(ctx.tableNo) || 0;
  } catch {
    return 0;
  }
}