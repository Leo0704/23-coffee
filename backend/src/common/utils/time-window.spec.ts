/**
 * 批次一回归护栏：TIME/DATE 双口径解析纯函数。
 * 固定输入断言，不依赖运行机器时区（实现均基于 toISOString/Intl）。
 */
import { beijingNowParts, hhmmOfUtcTime } from './beijing-time';

// Prisma 对 mysql TIME 列读回的形态：1970-01-01 基准的 UTC Date
function timeDate(h: number, m: number): Date {
  return new Date(Date.UTC(1970, 0, 1, h, m, 0));
}

describe('hhmmOfUtcTime（TIME 列 → HH:mm）', () => {
  it('开门 10:00 读回 Date → "10:00"（本地时区曾是 18:00 的 bug）', () => {
    expect(hhmmOfUtcTime(timeDate(10, 0))).toBe('10:00');
  });
  it('打烊 20:00 读回 Date → "20:00"（曾是 04:00 的 bug）', () => {
    expect(hhmmOfUtcTime(timeDate(20, 0))).toBe('20:00');
  });
  it('容忍 08:05、空值、非法值', () => {
    expect(hhmmOfUtcTime(timeDate(8, 5))).toBe('08:05');
    expect(hhmmOfUtcTime('10:30:00')).toBe('10:30');
    expect(hhmmOfUtcTime('1970-01-01T09:15:00.000Z')).toBe('09:15');
    expect(hhmmOfUtcTime(null)).toBe('');
    expect(hhmmOfUtcTime('')).toBe('');
  });
});

describe('beijingNowParts（北京口径日历/分钟）', () => {
  it('UTC 16:30（北京次日 00:30）日期进位，minuteOfDay 归零段', () => {
    const p = beijingNowParts(new Date('2024-06-15T16:30:00Z'));
    expect(p.dateStr).toBe('2024-06-16');
    expect(p.minuteOfDay).toBe(30);
  });
  it('北京 18:00（UTC 10:00）minuteOfDay=1080', () => {
    const p = beijingNowParts(new Date('2024-06-15T10:00:00Z'));
    expect(p.dateStr).toBe('2024-06-15');
    expect(p.minuteOfDay).toBe(18 * 60);
  });
  it('北京 08:00（UTC 00:00）minuteOfDay=480 —— 库存开门补货判定基准', () => {
    const p = beijingNowParts(new Date('2024-06-15T00:00:00Z'));
    expect(p.minuteOfDay).toBe(8 * 60);
  });
});
