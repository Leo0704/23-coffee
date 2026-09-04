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

/** 北京时间「今天 + deltaDays」的月/日（用于生日扫档） */
export function beijingDatePlusDays(deltaDays: number, d = new Date()): { year: number; month: number; day: number } {
  const start = beijingStartOfDay(d);
  const target = new Date(start.getTime() + deltaDays * 86400000);
  return beijingYmd(target);
}

/** 两个北京日历日相差几天（b - a） */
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
