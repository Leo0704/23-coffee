// 消费方式（serveType）：小程序三入口 → 下单场景。与订单 orders.serve_type 一致
export const SERVE = {
  DINE: 1, // 堂食：坐店喝，不产生打包
  PACK: 2, // 打包自取：外带，需要包装
  DELIVERY: 3, // 外卖配送：外带，需要包装（deliveryType=2）
} as const;

// 各 serveType 文案（订单展示/收银台/统计通用）
export const SERVE_TEXT: Record<number, string> = {
  [SERVE.DINE]: '堂食',
  [SERVE.PACK]: '打包',
  [SERVE.DELIVERY]: '外卖',
};

export const serveText = (s: any): string => SERVE_TEXT[Number(s)] || (Number(s) === 3 ? '外卖' : '打包');

// 是否“外带”（打包/外卖 → 需要按“仅外带”标记扣包装）
export const isTakeaway = (s: any): boolean => {
  const n = Number(s);
  return n === SERVE.PACK || n === SERVE.DELIVERY;
};
