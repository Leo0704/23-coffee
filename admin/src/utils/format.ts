export const money = (cents: number) => `¥${((cents || 0) / 100).toFixed(2)}`;

/**
 * 把接口返回的 ISO 时间按**浏览器本地时区**格式化。
 * 不要再用 String(v).slice(0, 16)：接口是 UTC（带 Z），直接截串会让北京时间慢 8 小时。
 */
export function localDate(v: string | Date | null | undefined, withTime = false) {
  if (!v) return '—';
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return withTime ? `${day} ${p(d.getHours())}:${p(d.getMinutes())}` : day;
}

function ymdParts(ymd: string) {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]) };
}

function mdLabel(ymd: string) {
  const p = ymdParts(ymd);
  return p ? `${p.mo}月${p.d}日` : ymd;
}

/** 完整日期时间：9月8日 20:31（跨年补年份）；传 Date/ISO 串均可 */
export function dtLabel(v: string | Date | null | undefined) {
  if (!v) return '—';
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const day = sameYear ? `${d.getMonth() + 1}月${d.getDate()}日` : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  return `${day} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function toMin(hhmm?: string) {
  const m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function ymdNow() {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

/** 顾客选的是整点一小时档（23:00～23:59），看板只说「23:00 取」，不把区间甩出来 */
function slotLabel(start?: string, end?: string) {
  if (!start) return '';
  const a = toMin(start);
  const b = toMin(end);
  if (a != null && b != null && b - a === 59) return start;
  if (end && end !== start) return `${start}-${end}`;
  return start;
}

/** 取货时间：今天 / 9月9日 + 整点档（明天不写「明天」，避免隔日对不上） */
export function pickupWhen(o: {
  status?: number;
  pickupDate?: string;
  _pickupDate?: string;
  _isToday?: boolean;
  _isOverdue?: boolean;
  _pickupStart?: string;
  _pickupEnd?: string;
}) {
  const date = o._pickupDate || String(o.pickupDate || '').slice(0, 10);
  const today = ymdNow();
  const isToday = o._isToday ?? (date === today);
  const stillOpen = o.status !== 8 && o.status !== 9 && o.status !== 10;
  const isOverdue = stillOpen && (o._isOverdue ?? Boolean(date && date < today));
  const slot = slotLabel(o._pickupStart, o._pickupEnd);
  let day = '';
  if (isOverdue) day = date ? `逾期 ${mdLabel(date)}` : '逾期';
  else if (isToday) day = `今天(${mdLabel(date)})`;
  else if (date) day = mdLabel(date);
  if (day && slot) return `${day} ${slot} 取`;
  if (slot) return `${slot} 取`;
  if (day) return day;
  return '未选时间';
}

export function itemsText(o: { items?: { qty?: number; productSnapshot?: { name?: string } }[] }) {
  const items = o.items || [];
  const qty = items.reduce((s, it) => s + (it.qty || 0), 0);
  // 做单的人要一眼看全：至少列前三样，别只给第一样 +「等 N 件」
  const names = items.map((it) => it.productSnapshot?.name).filter(Boolean) as string[];
  if (!names.length) return qty ? `共${qty}件` : '—';
  const shown = names.slice(0, 3).join('、');
  const more = names.length > 3 || qty > names.length;
  return `${shown}${more ? ` 等${qty}件` : ''}`;
}

export function payText(payMethod?: number) {
  if (payMethod === 9) return '现金';
  if (payMethod === 2) return '余额';
  if (payMethod === 0) return '';
  if (payMethod == null) return '';
  return '微信';
}

// 订单状态语义：1待付款 2已付款 8已完成 10已取消（旧 3~9 已停用）
export const statusName = (s: number) => {
  return ({ 1: '待付款', 2: '已付款', 8: '已完成', 10: '已取消' } as Record<number, string>)[s] || s;
};

export type TagType = 'default' | 'success' | 'warning' | 'error' | 'gray';
// 订单状态 → tag 类型（统一各页面的状态色）
export const statusTagType = (s: number): TagType => {
  if (s === 1) return 'warning';   // 待付款
  if (s === 8) return 'success';   // 已完成
  if (s === 10) return 'gray';     // 已取消
  return 'default';                // 其它（流程中，咖色）
};
