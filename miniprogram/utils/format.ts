export function formatMoney(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function formatDate(d: string | Date): string {
  const date = typeof d === 'string' ? new Date(d) : d;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function relativeTime(d: string | Date): string {
  const date = typeof d === 'string' ? new Date(d) : d;
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return Math.floor(diff / 60_000) + ' 分钟前';
  if (diff < 86400_000) return Math.floor(diff / 3600_000) + ' 小时前';
  if (diff < 604800_000) return Math.floor(diff / 86400_000) + ' 天前';
  return formatDate(date);
}

export const ORDER_STATUS: Record<number, string> = {
  1: '待付款',
  2: '已付款',
  3: '制作中',
  4: '已备好',
  5: '配送中',
  6: '已送达',
  7: '已自提',
  8: '已完成',
  9: '已退款',
  10: '已取消',
};

export const DELIVERY_LABEL: Record<number, string> = {
  1: '到店自提',
  2: '配送上门',
  3: '团长点',
};

export const STAGE_LABEL: Record<number, string> = {
  1: '准备中',
  2: '打发',
  3: '烘烤',
  4: '装饰',
  5: '完成',
};