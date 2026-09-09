/**
 * 幂等键：每次「提交意图」生成一次性 key，该次提交的重试复用同 key，
 * 结束后由调用方轮换（防双击/网络重试重复下单、重复扣库存）。
 */
export function newIdemKey(): string {
  return `mp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
