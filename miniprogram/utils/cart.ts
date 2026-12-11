// 购物车（按渠道分车：dine堂食 / pickup打包 / delivery外卖）
// 存本地 storage，键含店铺与渠道，互不串车。
// 每项含商品快照 + 顾客选择（规格/糖冰/数量）+ 交付信息（预约品可带 pickupDate/时段）

import { logWarn } from './log';

export interface CartItem {
  lineId?: string; // 行号，改数量/删除用，避免 wx:key=index 点错行
  productId: number;
  name: string;
  catName: string;
  price: number; // 单价(分)
  specName?: string;
  qty: number;
  isPreorder?: number; // 1=预约类(可选未来日期)，0/空=现做
  freeCupEligible?: number; // 1=会员可免一杯（后台商品标签，结算页据此显示开关）
  customOptions?: { message?: string };
  // 冰热：0=不分 1=热 2=冰；豆子：0=未选 1=豆① 2=豆②。
  // 必须单独存：以前靠备注文字区分，但“热”和“冰”旧备注里根本没写，不同温度会合成同一行
  temp?: number;
  bean?: number;
  beanName?: string;
  pickupDate?: string;
  pickupTimeStart?: string;
  pickupTimeEnd?: string;
}

export type CartMode = 'dine' | 'pickup' | 'delivery';

const keyOf = (shopId: number, mode: CartMode) => `cart:${shopId}:${mode}`;

function genLineId() {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function normItem(it: CartItem): CartItem {
  const message = (it.customOptions && it.customOptions.message) || '';
  return {
    ...it,
    lineId: it.lineId || genLineId(),
    productId: Number(it.productId),
    qty: Math.max(1, Number(it.qty) || 1),
    specName: it.specName || '',
    customOptions: message ? { message } : undefined,
    temp: Number(it.temp) === 1 ? 1 : Number(it.temp) === 2 ? 2 : 0,
    bean: Number(it.bean) === 1 || Number(it.bean) === 2 ? Number(it.bean) : 0,
    pickupDate: (it.pickupDate || '').slice(0, 10) || undefined,
    pickupTimeStart: it.pickupTimeStart || undefined,
    pickupTimeEnd: it.pickupTimeEnd || undefined,
  };
}

export function getCart(shopId: number, mode: CartMode): CartItem[] {
  try {
    const raw = wx.getStorageSync(keyOf(shopId, mode));
    if (!Array.isArray(raw)) return [];
    let dirty = false;
    let items = raw.map((it: CartItem) => {
      if (it && it.lineId) return it;
      dirty = true;
      return normItem(it || ({} as CartItem));
    });
    // 取货日已过的行直接剔除并回写：车无 TTL 时隔日打开会带着过期日期去试算必失败、还得手动逐行删
    const now = new Date();
    const todayLocal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const fresh = items.filter((it) => !it.pickupDate || String(it.pickupDate).slice(0, 10) >= todayLocal);
    if (fresh.length !== items.length) { dirty = true; items = fresh; }
    if (dirty) saveCart(shopId, mode, items);
    return items;
  } catch { return []; }
}

export function saveCart(shopId: number, mode: CartMode, items: CartItem[]) {
  // 写缓存失败（多为存储配额满）不该打断下单，但必须留痕，否则「购物车莫名清空」无从查起
  try { wx.setStorageSync(keyOf(shopId, mode), items); } catch (e) { logWarn('cart', '购物车写入失败', e); }
}

// 同款同规格同备注同冰热同豆子同时段才合并；不同取餐日拆开
// 导出给商品页 onShow 用：判断「当前所选配置」是否还在购物车里（确认页可能已把它删掉）
export function itemKey(it: CartItem): string {
  const msg = (it.customOptions && it.customOptions.message) || '';
  return `${Number(it.productId)}|${it.specName || ''}|${msg}|${Number(it.temp) || 0}|${Number(it.bean) || 0}|${(it.pickupDate || '').slice(0, 10)}|${it.pickupTimeStart || ''}`;
}

// 加购：同款(同规格同备注同时段)累加数量，否则新增
export function addToCart(shopId: number, mode: CartMode, it: CartItem): CartItem[] {
  const row = normItem(it);
  const items = getCart(shopId, mode);
  const k = itemKey(row);
  const idx = items.findIndex((x) => itemKey(x) === k);
  if (idx >= 0) {
    items[idx] = { ...items[idx], ...row, lineId: items[idx].lineId, qty: Math.min(99, items[idx].qty + row.qty) };
  } else {
    items.push(row);
  }
  saveCart(shopId, mode, items);
  return items;
}

// 去结算合进车：已在车里的按当前份数覆盖，不累加
export function upsertCart(shopId: number, mode: CartMode, it: CartItem): CartItem[] {
  const row = normItem(it);
  const items = getCart(shopId, mode);
  const k = itemKey(row);
  const idx = items.findIndex((x) => itemKey(x) === k);
  if (idx >= 0) items[idx] = { ...items[idx], ...row, lineId: items[idx].lineId, qty: row.qty };
  else items.push(row);
  saveCart(shopId, mode, items);
  return items;
}

export function clearCart(shopId: number, mode: CartMode) {
  try { wx.removeStorageSync(keyOf(shopId, mode)); } catch (e) { logWarn('cart', '购物车清除失败', e); }
}

export function cartTotal(items: CartItem[]): number {
  return (items || []).reduce((s, it) => s + (it.price || 0) * (it.qty || 0), 0);
}

/** 详情页「去结算」按钮金额口径：当前商品按所选规格/数量合并进购物车后的整车合计（与实际扣款一致）。纯计算、不写存储。 */
export function cartTotalAfterUpsert(shopId: number, mode: CartMode, row: CartItem): number {
  const items = (getCart(shopId, mode) || []).map((x) => ({ ...x }));
  const k = itemKey(row);
  const idx = items.findIndex((x) => itemKey(x) === k);
  if (idx >= 0) items[idx] = { ...items[idx], ...row, qty: row.qty };
  else items.push(row);
  return cartTotal(items);
}

// 去结算时把商品快照塞本地，别走 URL：微信页面路径大约只能带 1KB，
// 购物车 JSON 一带中文名/规格/备注就会被截断，结算页解析成空数组 →「请先选择商品」。
export type CheckoutDraft = {
  shopId: number;
  serveMode: CartMode;
  deliveryType: number;
  items: any[];
  fromCart?: boolean;
  pickupDate?: string;
  pickupTimeStart?: string;
  pickupTimeEnd?: string;
};

const CHECKOUT_KEY = 'checkout:draft';

export function setCheckoutDraft(draft: CheckoutDraft) {
  try { wx.setStorageSync(CHECKOUT_KEY, draft); } catch (e) { logWarn('cart', '结算快照写入失败', e); }
}

export function getCheckoutDraft(): CheckoutDraft | null {
  try {
    const d = wx.getStorageSync(CHECKOUT_KEY);
    if (d && Array.isArray(d.items) && d.items.length) return d;
    return null;
  } catch { return null; }
}

/** 用当前渠道购物车生成结算草稿。空车返回 false。 */
export function startCheckout(shopId: number, mode: CartMode): boolean {
  const cartItems = getCart(shopId, mode);
  if (!cartItems.length) return false;
  const items = cartItems.map((it) => ({
    lineId: it.lineId,
    productId: it.productId,
    name: it.name,
    catName: it.catName || '',
    specName: it.specName,
    qty: it.qty,
    unitPrice: it.price,
    subtotal: (it.price || 0) * (it.qty || 0),
    customOptions: it.customOptions,
    temp: Number(it.temp) || 0,
    bean: Number(it.bean) || 0,
    beanName: it.beanName || '',
    isPreorder: it.isPreorder || 0,
    // 归一成 0/1：结算页 WXML 只能做比较，不能调函数
    freeCupEligible: Number(it.freeCupEligible) === 1 ? 1 : 0,
    pickupDate: it.pickupDate || '',
    pickupTimeStart: it.pickupTimeStart || '',
    pickupTimeEnd: it.pickupTimeEnd || '',
  }));
  const dated = items.find((it) => it.pickupDate) || items[0];
  setCheckoutDraft({
    shopId,
    serveMode: mode,
    deliveryType: mode === 'delivery' ? 2 : 1,
    fromCart: true,
    items,
    pickupDate: dated?.pickupDate || undefined,
    pickupTimeStart: dated?.pickupTimeStart || undefined,
    pickupTimeEnd: dated?.pickupTimeEnd || undefined,
  });
  return true;
}
