/** 会员引擎纯函数（无 I/O）。金额单位：分。出厂：1 元实付商品额 = 1 积分。 */

export const EARN_RULE_NAME = '消费返积分';
export const EARN_EVENT = 'order.paid';
export const CENTS_PER_POINT = 100;

export type PaidCtx = {
  userId: number;
  orderId?: number | null;
  groupId?: number | null;
  goodsAmount: number;
  discountAmount: number;
  freightAmount: number;
  paidAmount: number;
  serveType?: number;
  deliveryType?: number;
  payMethod?: number | null;
};

export function netGoodsCents(goodsAmount: number, discountAmount: number): number {
  return Math.max(0, (Number(goodsAmount) || 0) - (Number(discountAmount) || 0));
}

export function earnPoints(netGoodsCentsVal: number): number {
  return Math.floor(Math.max(0, netGoodsCentsVal) / CENTS_PER_POINT);
}

export function bizIdOf(ctx: { orderId?: number | null; groupId?: number | null }): string {
  if (ctx.groupId) return `group:${ctx.groupId}`;
  return String(ctx.orderId || '');
}

export function idempotencyKey(event: string, bizId: string, ruleId: number, userId: number): string {
  return `${event}:${bizId}:${ruleId}:${userId}`;
}

/** 撞 result=3：仅同单补跑；他单占用则跳过 */
export function shouldResumeFulfill(
  existing: { result: number; orderId?: number | null; groupId?: number | null },
  ctx: { orderId?: number | null; groupId?: number | null },
): 'skip' | 'resume' | 'done' {
  if (existing.result === 1 || existing.result === 2) return 'done';
  if (existing.result !== 3) return 'skip';
  const sameOrder = !!ctx.orderId && existing.orderId === ctx.orderId;
  const sameGroup = !!ctx.groupId && existing.groupId === ctx.groupId;
  return sameOrder || sameGroup ? 'resume' : 'skip';
}

// ===== 报价期积分抵现（8.5 出厂口径）=====
export const POINTS_PER_YUAN = 100; // 100 分 = 1 元
export const REDEEM_RATIO = 50; // 抵现比例：最多抵剩余商品额的 50%
export const CAP_RATIO = 50; // 封顶比例：积分可占用的优惠额度天花板（商品额的 50%）

  /** 100 积分 → 1 元（先除到元再乘回，不足 1 元（100分）的零头不参与抵现） */
export function pointsToCents(points: number): number {
  return Math.floor(Math.max(0, points) / POINTS_PER_YUAN) * POINTS_PER_YUAN;
}
/** 抵现需要的积分（1 元 = 100 分） */
export function centsToPoints(cents: number): number {
  return Math.ceil(Math.max(0, cents));
}

export type QuoteInput = {
  totalAmount: number;
  freightAmount: number;
  levelDiscountRate?: number | null; // 95=95折，100/空=无折
  coupon?: { threshold: number; couponOffCents: number; stackable: number; discountRate?: number; maxDiscount?: number } | null;
  memberPoints: number;
  memberOccupied: number;
  /** 预览模式：只算不占（返回 needPoints 但调用方不落占用） */
};

export type QuoteResult = {
  levelOff: number;
  couponOff: number;
  pointsOff: number; // 积分实际抵现（分）
  discountAmount: number;
  finalAmount: number;
  needPoints: number; // 需要占用的积分（分值口径 1 元=100 分）
};

/**
 * 8.5 算价顺序（出厂）：等级折(商品额) → 券(折后) → 积分抵现(券后剩余商品额，
 * 上限 min(剩余商品额×抵现比例, 封顶空间, 可用积分对应金额))。
 * 封顶只砍积分，不削减折/券（合同 9/20）。
 */
export function quoteCalc(input: QuoteInput): QuoteResult {
  const goods = Math.max(0, Math.floor(input.totalAmount || 0));
  const freight = Math.max(0, Math.floor(input.freightAmount || 0));
  // 1) 等级折，只打商品额
  const rate = Math.min(100, Math.max(1, Math.floor(input.levelDiscountRate ?? 100)));
  const afterLevel = Math.floor((goods * rate) / 100);
  const levelOff = goods - afterLevel;
  // 2) 券打在折后（门槛按原商品额算）
  let couponOff = 0;
  const cp = input.coupon;
  if (cp && goods >= (cp.threshold || 0)) {
    if (cp.discountRate && cp.discountRate < 100) {
      couponOff = Math.floor((afterLevel * (100 - cp.discountRate)) / 100);
      if (cp.maxDiscount != null) couponOff = Math.min(couponOff, cp.maxDiscount);
    } else if (cp.couponOffCents > 0) {
      couponOff = cp.couponOffCents;
    }
    couponOff = Math.min(couponOff, afterLevel);
  }
  const afterCoupon = afterLevel - couponOff;
  // 3) 积分抵现：基数 = 折、券之后剩余商品额
  const capRoom = Math.max(0, Math.floor((goods * CAP_RATIO) / 100) - levelOff - couponOff);
  const ratioRoom = Math.floor((afterCoupon * REDEEM_RATIO) / 100);
  const maxPointsOff = Math.min(afterCoupon, capRoom, ratioRoom);
  const availCents = pointsToCents(Math.max(0, input.memberPoints || 0));
  const pointsOff = Math.max(0, Math.min(maxPointsOff, availCents));
  const needPoints = centsToPoints(pointsOff); // pointsOff 本身就是 100 的整数倍
  const discountAmount = levelOff + couponOff + pointsOff;
  const finalAmount = Math.max(0, goods + freight - discountAmount);
  return { levelOff, couponOff, pointsOff, discountAmount, finalAmount, needPoints };
}
