/**
 * 店铺设置 → PATCH /admin/shop 的纯映射。
 *
 * 单独抽出来是为了能单测：曾经「饮品选项」5 个字段（大杯加价、两个豆名 + 两个豆加价）
 * 在页面里能填、也提示保存成功，但 submit 的 payload 里整段漏掉，后端只更新传入的键，
 * 于是刷新后永远回到旧值。这类「页面有、请求没有」的漏字段，靠人眼 review 很容易再犯。
 */

export type ShopLike = Record<string, any>;

const numOrUndefined = (v: any): number | undefined => {
  if (v === '' || v == null) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

export function buildShopPayload(shop: ShopLike, open: string, close: string) {
  return {
    // 1营业 2休息 3关闭；缺省按营业，避免老数据被误写成休息
    status: numOrUndefined(shop.status) ?? 1,
    address: shop.address,
    longitude: numOrUndefined(shop.longitude) ?? null,
    latitude: numOrUndefined(shop.latitude) ?? null,
    contactPhone: shop.contactPhone,
    wechat: shop.wechat || undefined,
    pickupStart: open,
    pickupEnd: close,
    deliveryRadiusKm: numOrUndefined(shop.deliveryRadiusKm) ?? null,
    deliveryFeeWithin1: numOrUndefined(shop.deliveryFeeWithin1) ?? null,
    deliveryFee1to3: numOrUndefined(shop.deliveryFee1to3) ?? null,
    deliveryFeeFrom3: numOrUndefined(shop.deliveryFeeFrom3) ?? null,
    minDeliveryAmount: numOrUndefined(shop.minDeliveryAmount) ?? null,
    tableCount: numOrUndefined(shop.tableCount) ?? 0,
    // 星期甜品预约截止 HH:mm：清空时提交 null（后端转存 null 后按 18:00 兜底），让店主能恢复默认；不要 undefined（不提交=保留旧值、清不掉）
    weekdayCutoff: String(shop.weekdayCutoff || '').trim() || null,

    // —— 饮品选项（全店统一）：这 5 个字段就是曾经被整段漏掉的那组 ——
    largeCupExtra: numOrUndefined(shop.largeCupExtra) ?? 0,
    bean1Name: String(shop.bean1Name || '').trim() || undefined,
    bean1Extra: numOrUndefined(shop.bean1Extra) ?? 0,
    bean2Name: String(shop.bean2Name || '').trim() || undefined,
    bean2Extra: numOrUndefined(shop.bean2Extra) ?? 0,
  };
}
