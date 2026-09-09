import { useRef } from 'react';

/**
 * 幂等提交：每次「提交意图」生成一次性 Idempotency-Key，该次提交的重试复用同 key，
 * 成功/失败结束后轮换。后端幂等中间件按 token 命名空间缓存 200 响应 300 秒，
 * 双击/网络重试同 key 只会命中一次真实执行。
 * key 不要跨输入变化复用（会命中缓存返回旧响应）。
 */
export function useIdempotentSubmit() {
  const keyRef = useRef<string>(newKey());
  const getKey = () => keyRef.current;
  const rotate = () => { keyRef.current = newKey(); };
  return { getKey, rotate };
}

function newKey(): string {
  // crypto.randomUUID 现代浏览器均支持；兜底随机串
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
