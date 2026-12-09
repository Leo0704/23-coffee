/** 金额展示统一口径（分 → 元字符串）：
 *  formatMoney  = 固定两位小数（12345 → '123.45'），用于对账/订单明细；
 *  formatMoneySmart = 整数元省略小数（12300 → '123'、12550 → '125.5'），用于菜单/购物车等对外展示。 */
export function formatMoney(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function formatMoneySmart(cents: number): string {
  return (cents / 100).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
}

export function formatDate(d: string | Date): string {
  const date = typeof d === 'string' ? new Date(d) : d;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function formatDateTime(d: string | Date): string {
  const date = typeof d === 'string' ? new Date(d) : d;
  return `${formatDate(date)} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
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
  8: '已完成',
  10: '已取消',
};

// 订单状态文本：1待付款 / 2已付款 / 8已完成 / 10已取消
export function orderStatusText(status: number): string {
  const s = Number(status);
  return ORDER_STATUS[s] || '';
}
/** 手机号脱敏：138****5678（列表展示用；完整号仅在编辑/结算回显） */
export function maskPhone(phone: string): string {
  if (!phone || phone.length < 7) return phone;
  return phone.slice(0, 3) + '****' + phone.slice(-4);
}
