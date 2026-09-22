import { useRef } from 'react';

/**
 * 一次「提交意图」的幂等键持有器（纯逻辑，可单测）。
 *
 * 约定（这是防重复提交的命门，写错就等于没有幂等）：
 *   - 同一次意图的**每次重试都必须复用同一把 key**（get() 不变）；
 *   - **只有成功之后**才允许换 key（commit()）；
 *   - 失败千万不能换 —— 后端只在成功时缓存响应，失败后换 key 重试会被当成
 *     另一笔请求，于是重复入账（充值、建单都是这么出事的）。
 *
 * 注：下面的 useIdempotentSubmit 就是它的 React 包装，页面用哪个都行，
 *     但语义只有这一份（单测直接锁这里）。
 */
export function createIntentKey(gen: () => string = newIdemKey) {
  let key = '';
  return {
    /** 拿当前意图的 key；首次调用时生成 */
    get(): string {
      if (!key) key = gen();
      return key;
    },
    /** 提交成功时调用：下一次是新的意图 */
    commit(): void {
      key = '';
    },
    /** 仅供单测断言用，业务代码不要读 */
    peek(): string {
      return key;
    },
  };
}

export type IntentKey = ReturnType<typeof createIntentKey>;

/**
 * 幂等提交：每次「提交意图」生成一次性 Idempotency-Key，该次提交的重试复用同 key，
 * **只在成功之后**轮换。失败必须保留原 key —— 后端只在成功时缓存响应，
 * 失败后换 key 重试会被当成另一笔请求，反而重复执行（防重复提交的目的就落空了）。
 * key 不要跨输入变化复用（会命中缓存返回旧响应）。
 *
 * 语义实现见 createIntentKey（单测锁那里）。
 */
export function useIdempotentSubmit() {
  const ref = useRef<IntentKey | null>(null);
  if (!ref.current) ref.current = createIntentKey();
  // 语义与 createIntentKey 完全一致（单测锁的就是它）
  return {
    getKey: () => ref.current!.get(),
    rotate: () => ref.current!.commit(),
  };
}

function newKey(): string {
  // crypto.randomUUID 现代浏览器均支持；兜底随机串
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** 生成一把新 key。组件内请用 useIdempotentSubmit()；
 *  非组件场景（如用 useRef 自己持有「提交意图」的 key）用 createIntentKey()。 */
export function newIdemKey(): string {
  return newKey();
}
