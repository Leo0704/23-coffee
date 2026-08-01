export const money = (cents: number) => `¥${((cents || 0) / 100).toFixed(2)}`;

export const categoryName = (c: number) => ['', '蛋糕', '甜点', '面包', '节日款', '福袋'][c] || c;

export const categoryOptions = [
  { value: 1, label: '蛋糕' },
  { value: 2, label: '甜点' },
  { value: 3, label: '面包' },
  { value: 4, label: '节日款' },
  { value: 5, label: '福袋' },
];

export const ingCategoryOptions = [
  { value: 1, label: '奶油' },
  { value: 2, label: '面粉' },
  { value: 3, label: '水果' },
  { value: 4, label: '蛋' },
  { value: 5, label: '糖' },
  { value: 6, label: '其他' },
];

export const statusName = (s: number) => ['', '待付款', '已付款', '制作中', '已出炉', '配送中', '已送达', '已自提', '已完成', '已退款', '已取消'][s] || s;

export type TagType = 'default' | 'success' | 'warning' | 'error' | 'gray';
// 订单状态 → tag 类型（统一各页面的状态色）
export const statusTagType = (s: number): TagType => {
  if (s === 1) return 'warning';   // 待付款
  if (s === 8) return 'success';   // 已完成
  if (s === 9) return 'error';     // 已退款
  if (s === 10) return 'gray';     // 已取消
  return 'default';                // 2~7 流程中（咖色）
};
