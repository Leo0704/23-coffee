/**
 * 纯逻辑单测：北京时间工具（订单按北京日历日做关单/取消回补判断的基准）。
 * 断言不依赖运行机器时区。
 */
import {
  beijingStartOfDay,
  beijingYmd,
  beijingMonthRange,
  beijingDateOnlyToUtc,
  beijingYmdOfUtc,
} from './beijing-time';

describe('beijing-time', () => {
  it('beijingYmd 在 UTC 边界时刻仍返回北京日历日', () => {
    // 2024-01-01 00:30 北京时间 = 2023-12-31 16:30 UTC
    const d = new Date('2023-12-31T16:30:00Z');
    const ymd = beijingYmd(d);
    expect(ymd).toEqual({ year: 2024, month: 1, day: 1 });
    // 北京 2024-06-15 23:59 = UTC 15:59 同日
    const d2 = new Date('2024-06-15T15:59:00Z');
    expect(beijingYmd(d2)).toEqual({ year: 2024, month: 6, day: 15 });
  });

  it('beijingStartOfDay 返回当天北京 0 点的 UTC 时刻（即前一日 16:00Z）', () => {
    const d = new Date('2024-06-15T10:00:00Z');
    const start = beijingStartOfDay(d);
    expect(start.toISOString()).toBe('2024-06-14T16:00:00.000Z');
  });

  it('beijingMonthRange 返回北京当月 [月初,下月初)', () => {
    const d = new Date('2024-03-31T18:00:00Z'); // 北京 2024-04-01
    const { from, to } = beijingMonthRange(d);
    expect(from.toISOString()).toBe('2024-03-31T16:00:00.000Z'); // 4/1 00:00 北京
    expect(to.toISOString()).toBe('2024-04-30T16:00:00.000Z'); // 5/1 00:00 北京
  });

  // 回归：endOfDay 分支骨经写成 d-1，导致「当日结束」少算一整天。
  // 消费方是发券/送积分规则的活动时间窗（membership.admin.service），后果：
  // 活动最后一天整日不生效；起止填同一天的活动因 start>end 直接存不进去；后台回显日期少一天。
  it('beijingDateOnlyToUtc：当日 00:00 / 23:59:59.999 必须落在同一北京日历日', () => {
    expect(beijingDateOnlyToUtc('2024-06-15').toISOString()).toBe('2024-06-14T16:00:00.000Z'); // 北京 6/15 00:00
    expect(beijingDateOnlyToUtc('2024-06-15', true).toISOString()).toBe('2024-06-15T15:59:59.999Z'); // 北京 6/15 23:59:59.999
    // 回显必须回到同一天（否则店主每次打开表单日期都莫名少一天）
    expect(beijingYmdOfUtc(beijingDateOnlyToUtc('2024-06-15'))).toBe('2024-06-15');
    expect(beijingYmdOfUtc(beijingDateOnlyToUtc('2024-06-15', true))).toBe('2024-06-15');
    // 月末/跨年边界
    expect(beijingYmdOfUtc(beijingDateOnlyToUtc('2024-02-29', true))).toBe('2024-02-29');
    expect(beijingYmdOfUtc(beijingDateOnlyToUtc('2024-12-31', true))).toBe('2024-12-31');
  });

  it('beijingDateOnlyToUtc：非法输入报错（不静默返回 Invalid Date）', () => {
    expect(() => beijingDateOnlyToUtc('2024/06/15')).toThrow();
    expect(() => beijingDateOnlyToUtc('')).toThrow();
  });
});
