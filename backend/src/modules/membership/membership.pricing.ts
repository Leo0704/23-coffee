// 会员定价/抽奖的纯函数（无 DB、无随机源，便于单测锁死金额口径）。
// 所有金额单位都是「分」，随机数由调用方传入，函数本身可复现。

export type MemberPricing = {
  isMember: boolean;
  /** 商品总额（不含运费，分） */
  goodsCents: number;
  /** 运费（永不参与抵扣，分） */
  freightCents: number;
  /** 本单要核销的免费杯数量 */
  cupCount: number;
  /** 每杯可抵扣的金额（已按商品单价与封顶价取小），由调用方逐杯算好 */
  cupDiscountCents: number;
  /** 每杯立减金额（配置值，分） */
  orderOffCents: number;
  /** 参与「每杯立减」的杯数：调用方已排除「被免费杯抵掉的那杯」和「所属大分类不参与立减」的商品 */
  offEligibleCups: number;
};

export type PricedOrder = {
  /** 实际抵扣总额（免杯 + 立减） */
  discountCents: number;
  /** 其中免费杯抵扣 */
  cupDiscountCents: number;
  /** 其中每杯立减（= 每杯金额 × 参与杯数） */
  orderOffAppliedCents: number;
  /** 应付 = 商品 + 运费 − 抵扣，恒 ≥ 0 */
  finalCents: number;
};

/**
 * 订单金额口径（唯一真相）：
 *   1) 每杯立减：参与杯数 × 每杯金额；免费杯抵掉的那一杯不再立减（不免杯的其余杯照减）；
 *   2) 运费不参与任何抵扣；
 *   3) 应付不低于 0（抵扣不会倒找钱）。
 */
export function priceMemberOrder(p: MemberPricing): PricedOrder {
  const goods = Math.max(0, Math.floor(p.goodsCents));
  const freight = Math.max(0, Math.floor(p.freightCents));
  const cups = Math.max(0, Math.floor(p.cupCount));
  const eligibleCups = Math.max(0, Math.floor(p.offEligibleCups));
  const cupDiscount = p.isMember && cups > 0 ? Math.min(goods, Math.max(0, Math.floor(p.cupDiscountCents))) : 0;
  // 每杯立减只能吃「免杯抵扣后剩下的商品额」：被免掉的那杯不能再抵一次，否则分项之和会超过商品额
  const offRoom = Math.max(0, goods - cupDiscount);
  const off = p.isMember
    ? Math.min(offRoom, Math.max(0, Math.floor(p.orderOffCents)) * eligibleCups)
    : 0;
  const discount = Math.min(goods + freight, cupDiscount + off);
  return {
    discountCents: discount,
    cupDiscountCents: cupDiscount,
    orderOffAppliedCents: off,
    finalCents: Math.max(0, goods + freight - discount),
  };
}

/** 单杯能抵多少：商品单价与该杯封顶价取小（封顶 0/空 → 不封顶） */
export function freeCupUnitDiscount(unitPriceCents: number, capCents?: number | null): number {
  const unit = Math.max(0, Math.floor(unitPriceCents));
  const cap = capCents == null ? null : Math.floor(capCents);
  // 后台「填 0 表示不封顶」：0 / 负数 / 空 一律当没配封顶，否则 0 会被算成免 0 元
  if (cap == null || !Number.isFinite(cap) || cap <= 0) return unit;
  return Math.min(unit, cap);
}

/** 一笔会员实付订单应累加的抽奖预算（万分比换算，四舍五入到分） */
export function accrueBudgetCents(paidCents: number, marginRateBp: number, extractRateBp: number): number {
  const paid = Math.max(0, Math.floor(paidCents));
  if (paid === 0) return 0;
  const margin = Math.min(10000, Math.max(0, Math.floor(marginRateBp)));
  const extract = Math.min(10000, Math.max(0, Math.floor(extractRateBp)));
  return Math.round((paid * margin * extract) / 10000 / 10000);
}

/**
 * 单个奖品的返现金额（分）：固定红包 = 固定金额；免单 = 该单实付（cap 封顶）；
 * 随机红包 = [min,max] 随机；实物礼品不在这里返现，由 drawLottery 单独写待领取凭证。
 * @param rand01 调用方传入 [0,1) 的随机数（随机红包用；其余类型忽略）
 */
export function prizeAmountCents(
  prize: { type: number; amountCents?: number | null; minCents?: number | null; maxCents?: number | null; capCents?: number | null },
  orderPaidCents: number,
  rand01: number,
): number {
  const int = (v: any) => (Number.isFinite(Number(v)) ? Math.max(0, Math.floor(Number(v))) : 0);
  if (Number(prize.type) === 0) return int(prize.amountCents);
  if (Number(prize.type) === 1) {
    const paid = int(orderPaidCents);
    const cap = prize.capCents == null ? paid : int(prize.capCents);
    return Math.min(paid, cap);
  }
  if (Number(prize.type) === 2) {
    const lo = int(prize.minCents);
    const hiRaw = prize.maxCents == null ? lo : int(prize.maxCents);
    const hi = Math.max(lo, hiRaw);
    if (hi === lo) return lo;
    const r = Math.max(0, Math.min(0.999999, Number(rand01) || 0));
    return lo + Math.floor(r * (hi - lo + 1));
  }
  return 0;
}
