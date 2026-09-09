/** 规则条件求值（与线上同一套，试算只读也走这里）。 */

export type CondFacts = {
  netGoods: number;
  serveType: number;
  deliveryType: number;
  weekday: number; // 0=周日
  hour: number;
  dateStr: string; // YYYY-MM-DD
  levelId: number;
  growth: number;
  spent: number;
  lastPaidDays: number | null; // null=从未消费
  tagIds: number[];
  isFirst: boolean;
};

function num(v: any): number {
  return Number(v) || 0;
}

function cmp(left: number, op: string, right: number): boolean {
  if (op === '=' || op === '==') return left === right;
  if (op === '>=') return left >= right;
  if (op === '<=') return left <= right;
  if (op === '>') return left > right;
  if (op === '<') return left < right;
  if (op === '!=') return left !== right;
  return true;
}

/** AND 组合。未知 type 视为通过（旧规则不因新积木失效）。 */
export function evalConditionList(conditions: any, facts: CondFacts): boolean {
  const list = Array.isArray(conditions) ? conditions : [];
  for (const c of list) {
    const t = c?.type;
    const op = String(c?.op || '>=');
    const val = c?.value;
    if (t === 'amount') {
      if (!cmp(facts.netGoods, op, num(val))) return false;
    } else if (t === 'level') {
      if (!cmp(facts.levelId, op, num(val))) return false;
    } else if (t === 'growth') {
      if (!cmp(facts.growth, op, num(val))) return false;
    } else if (t === 'spent') {
      if (!cmp(facts.spent, op, num(val))) return false;
    } else if (t === 'serveType') {
      const ok = Array.isArray(val) ? val.map(Number).includes(facts.serveType) : facts.serveType === num(val);
      if (op === 'not' || op === 'notin') { if (ok) return false; }
      else if (!ok) return false;
    } else if (t === 'deliveryType') {
      const ok = Array.isArray(val) ? val.map(Number).includes(facts.deliveryType) : facts.deliveryType === num(val);
      if (!ok) return false;
    } else if (t === 'lastPaidDays') {
      if (facts.lastPaidDays == null) return false;
      if (!cmp(facts.lastPaidDays, op, num(val))) return false;
    } else if (t === 'tag') {
      const id = num(val);
      const has = facts.tagIds.includes(id);
      if (op === 'not' || op === '不含') { if (has) return false; }
      else if (!has) return false;
    } else if (t === 'date') {
      if (facts.dateStr !== String(val)) return false;
    } else if (t === 'weekday') {
      const days = Array.isArray(val) ? val.map(Number) : String(val).split(',').map(Number);
      if (!days.includes(facts.weekday)) return false;
    } else if (t === 'hour') {
      if (typeof val === 'string' && val.includes('-')) {
        const [a, b] = val.split('-').map(Number);
        if (facts.hour < a || facts.hour > b) return false;
      } else {
        const start = num(c.start ?? val);
        const end = num(c.end ?? c.value2 ?? start);
        if (facts.hour < start || facts.hour > end) return false;
      }
    } else if (t === 'first') {
      const want = val === 0 || val === false || val === '0' ? false : true;
      if (facts.isFirst !== want) return false;
    }
  }
  return true;
}
