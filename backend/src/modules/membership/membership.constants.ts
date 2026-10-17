/** 会员体系定稿参数（金额单位：分） */
export const MEMBER = {
  REGISTER_POINTS: 50,
  REFERRAL_COUPON_CENTS: 600, // 6 元无门槛
  REFERRAL_MONTHLY_CAP: 5,
  COUPON_VALID_DAYS: 30,
  // 会员 9 折：单笔在线充值 ≥ 门槛解锁永久资格，仅余额支付时生效
  RECHARGE_DISCOUNT_THRESHOLD_CENTS: 20000,
  RECHARGE_DISCOUNT_RATE: 0.9,
  POINTS_VALID_MONTHS: 12,
  // PointLog.type
  POINT_REGISTER: 1,
  POINT_ORDER: 2,
  POINT_REDEEM: 3,
  POINT_REFUND: 4,
  POINT_EXPIRE: 5,
  POINT_LOTTERY_COST: 6, // 花积分抽奖扣减
  POINT_LOTTERY_WIN: 7, // 抽奖中积分奖品
  // BalanceLog.type（余额流水，金额=分）
  BALANCE_RECHARGE: 1, // 后台充值
  BALANCE_PAY: 2, // 余额支付订单
  BALANCE_REFUND: 3, // 退款/取消返还
  BALANCE_ADJUST: 4, // 后台手动调整
};
