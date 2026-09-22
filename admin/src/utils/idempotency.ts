import { useRef } from 'react';

/**
 * 幂等提交：每次「提交意图」生成一次性 Idempotency-Key，该次提交的重试复用同 key，
 * **只在成功之后**轮换。失败必须保留原 key —— 后端只在成功时缓存响应，
 * 失败后换 key 重试会被当成另一笔请求，反而重复执行（防重复提交的目的就落空了）。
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

/** 生成一把新 key。组件内请用 useIdempotentSubmit()；
 *  非组件场景（如用 useRef 自己持有「提交意图」的 key）用这个。 */
export function newIdemKey(): string {
  return newKey();
}
