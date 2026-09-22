/** 一律按北京时间（Asia/Shanghai）计算日历日，不依赖服务器本地时区。 */

const TZ = 'Asia/Shanghai';

function partsInBeijing(d = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const map: Record<string, string> = {};
  for (const p of fmt.formatToParts(d)) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

/** 北京时间「当天 0 点」对应的 UTC Date */
export function beijingStartOfDay(d = new Date()): Date {
  const { year, month, day } = partsInBeijing(d);
  // Asia/Shanghai 无夏令时，固定 UTC+8
  return new Date(Date.UTC(year, month - 1, day, -8, 0, 0, 0));
}

/** 北京时间当前日历的年月日 */
export function beijingYmd(d = new Date()): { year: number; month: number; day: number } {
  const { year, month, day } = partsInBeijing(d);
  return { year, month, day };
}

/** 北京时间当月 [月初 0 点, 下月月初 0 点) */
export function beijingMonthRange(d = new Date()): { from: Date; to: Date } {
  const { year, month } = partsInBeijing(d);
  const from = new Date(Date.UTC(year, month - 1, 1, -8, 0, 0, 0));
  const to = new Date(Date.UTC(year, month, 1, -8, 0, 0, 0));
  return { from, to };
}

/** 'YYYY-MM-DD'（北京时间，管理端日期选择器值）→ UTC 时刻。endOfDay=true 取当天 23:59:59.999 */
export function beijingDateOnlyToUtc(dateStr: string, endOfDay = false): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  if (!m) throw new Error(`invalid beijing date: ${dateStr}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // Asia/Shanghai 固定 UTC+8：北京 00:00 = UTC 前一天 16:00；北京当天 23:59:59.999 = UTC 当天 15:59:59.999
  return endOfDay
    ? new Date(Date.UTC(y, mo - 1, d, 15, 59, 59, 999))
    : new Date(Date.UTC(y, mo - 1, d, -8, 0, 0, 0));
}

/** UTC Date → 北京时间的 'YYYY-MM-DD' 串（管理端回显时间窗） */
export function beijingYmdOfUtc(d: Date | string | null): string {
  if (!d) return '';
  const t = typeof d === 'string' ? new Date(d) : new Date(d.getTime());
  const { year, month, day } = partsInBeijing(t);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** mysql TIME 值统一成 'HH:mm'；空返回 ''。
 *  Prisma 把 TIME 列读成 1970 基准的 Date，其 UTC 时刻即存库时刻，必须用 toISOString 口径（本地 getHours 会 +8）。 */
export function hhmmOfUtcTime(v: any): string {
  if (!v) return '';
  const s = v instanceof Date ? v.toISOString() : String(v);
  const m = s.match(/(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : '';
}

/** 北京时间当前时刻拆解：年月日、dateStr('YYYY-MM-DD')、minuteOfDay(0-1439) */
export function beijingDatePlusDays(deltaDays: number, d = new Date()): { year: number; month: number; day: number } {
  const start = beijingStartOfDay(d);
  const target = new Date(start.getTime() + deltaDays * 86400000);
  return beijingYmd(target);
}

/** 两个北京日历日相差几天（a - b） */
export function beijingDiffCalendarDays(aYmd: { year: number; month: number; day: number }, b = new Date()): number {
  const a = new Date(Date.UTC(aYmd.year, aYmd.month - 1, aYmd.day, -8, 0, 0, 0));
  const b0 = beijingStartOfDay(b);
  return Math.round((a.getTime() - b0.getTime()) / 86400000);
}

export function beijingYearStart(d = new Date()): Date {
  const { year } = partsInBeijing(d);
  return new Date(Date.UTC(year, 0, 1, -8, 0, 0, 0));
}

/** 12 个日历月前的北京时间此刻（积分过期用） */
export function beijingMonthsAgo(months: number, d = new Date()): Date {
  const p = partsInBeijing(d);
  const utc = Date.UTC(p.year, p.month - 1 - months, p.day, p.hour - 8, p.minute, p.second);
  return new Date(utc);
}

export const BEIJING_TZ = TZ;

export function beijingNowParts(d = new Date()) {
  const p = partsInBeijing(d);
  const dateStr = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  return { ...p, dateStr, minuteOfDay: p.hour * 60 + p.minute };
}
