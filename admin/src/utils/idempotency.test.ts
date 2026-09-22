import { describe, expect, it } from 'vitest';
import { createIntentKey, newIdemKey } from './idempotency';

/**
 * 后台「防重复提交」的命门就在这里，所以单独用真实断言锁住。
 *
 * 为什么值得写：这一批修的两个重复入账问题（充值与收银台建单）根因都不是
 * 「没传 key」，而是 **key 在失败时被换掉了** —— 后端只在成功时缓存响应，
 * 失败后换 key 重试会被当成另一笔请求，于是重复入账（且充值没有撤销路径）。
 */
describe('前端幂等键（提交意图）', () => {
  it('同一次意图内反复取 key：必须是同一把（重试才能命中后端幂等）', () => {
    const k = createIntentKey();
    const first = k.get();
    expect(first).toBeTruthy();
    expect(k.get()).toBe(first);
    expect(k.get()).toBe(first);
  });

  it('失败重试（不调 commit）：key 不许变 —— 这就是「失败后换 key」那个 bug 的护栏', () => {
    const k = createIntentKey();
    const before = k.get();
    // 模拟：请求失败 → 页面 catch → 用户再点一次 → 又取 key
    expect(k.get()).toBe(before);
    expect(k.get()).toBe(before);
  });

  it('成功之后 commit：下一次提交必须是新的意图（新 key）', () => {
    const k = createIntentKey();
    const first = k.get();
    k.commit();
    const second = k.get();
    expect(second).not.toBe(first);
    expect(k.peek()).toBe(second);
  });

  it('newIdemKey 生成不同的 key（避免固定 key 导致缓存串响应）', () => {
    const set = new Set(Array.from({ length: 50 }, () => newIdemKey()));
    expect(set.size).toBe(50);
  });
});
