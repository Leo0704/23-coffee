import { evalConditionList, CondFacts } from './membership.conditions';

const base: CondFacts = {
  netGoods: 2800, serveType: 2, deliveryType: 1, weekday: 3, hour: 9,
  dateStr: '2026-04-08', levelId: 2, growth: 60000, spent: 60000,
  lastPaidDays: 10, tagIds: [1], isFirst: false,
};

describe('evalConditionList', () => {
  it('空条件通过', () => {
    expect(evalConditionList([], base)).toBe(true);
  });
  it('金额 AND 等级', () => {
    expect(evalConditionList([{ type: 'amount', op: '>=', value: 2000 }, { type: 'level', op: '>=', value: 2 }], base)).toBe(true);
    expect(evalConditionList([{ type: 'amount', op: '>=', value: 9000 }], base)).toBe(false);
  });
  it('星期 / 时段 / 标签', () => {
    expect(evalConditionList([{ type: 'weekday', value: [3, 5] }], base)).toBe(true);
    expect(evalConditionList([{ type: 'hour', start: 8, end: 10 }], base)).toBe(true);
    expect(evalConditionList([{ type: 'tag', op: '含', value: 1 }], base)).toBe(true);
    expect(evalConditionList([{ type: 'tag', op: 'not', value: 1 }], base)).toBe(false);
  });
  it('是否首单', () => {
    expect(evalConditionList([{ type: 'first', value: 1 }], { ...base, isFirst: true })).toBe(true);
    expect(evalConditionList([{ type: 'first', value: 1 }], base)).toBe(false);
  });
});
