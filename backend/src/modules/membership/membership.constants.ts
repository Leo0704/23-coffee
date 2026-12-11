/** 会员体系 v3 定稿参数（金额单位：分） */
export const MEMBER = {
  // 会员：单笔充值 ≥ 100 元解锁，永久。真实值读 member_config（单行表），这里是兜底默认
  MEMBER_THRESHOLD_CENTS: 10000,
  ORDER_OFF_CENTS: 200, // 会员每杯立减 2 元
  FREE_CUP_CAP_CENTS: 3000, // 每杯免单封顶 30 元
  // 抽奖月预算仅作后台对账参考，不再限制中奖（万分比：6000=60%，800=8%）
  LOTTERY_MARGIN_RATE_BP: 6000,
  LOTTERY_EXTRACT_RATE_BP: 800,
  // BalanceLog.type（余额流水，金额=分）
  BALANCE_RECHARGE: 1, // 后台充值
  BALANCE_PAY: 2, // 余额支付订单
  BALANCE_REFUND: 3, // 历史：退款/取消返还（退款功能已下线）
  BALANCE_ADJUST: 4, // 后台手动调整
  BALANCE_LOTTERY_WIN: 5, // 抽奖返现
  BALANCE_LOTTERY_CLAWBACK: 6, // 历史：中奖单退款扣回（退款功能已下线）
};

/** 免费杯来源（free_cups.source） */
export const FREE_CUP = {
  FIRST: 'first_cup', // 成为会员送的一杯
  REFERRAL: 'referral', // 老带新，邀请人得一杯
  INVITEE: 'invitee_bonus', // 老带新，被邀请人入会额外得的杯（双向奖励）
  MANUAL: 'manual', // 后台手动补发
  STATUS_UNUSED: 1,
  STATUS_USED: 2,
};

/** 营销配置兜底默认（marketing_config 读不到时用） */
export const MARKETING = {
  NEWCOMER_OFF: 0,
  NEWCOMER_INVITED_ONLY: 1,
  NEWCOMER_ALL: 2,
  DEFAULT_NEWCOMER_MODE: 2,
  DEFAULT_INVITEE_BONUS_CUPS: 1,
  MAX_INVITEE_BONUS_CUPS: 3,
  MAX_BANNERS: 5,
};

/** 奖品类型（lottery_prizes.type） */
export const PRIZE_TYPE = {
  CASH: 0, // 固定红包：固定金额返余额
  FREE_ORDER: 1, // 本单免单：返该单实付，capCents 封顶
  RANDOM_CASH: 2, // 随机红包：min~max 随机金额返余额
  GIFT: 4, // 神秘礼品：到店领取实物，不返余额
};
