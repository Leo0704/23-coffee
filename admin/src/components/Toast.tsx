import { useCallback, useEffect, useRef, useState } from 'react';

// 全站统一的操作反馈：底部居中浮层（复用 .todo-hint 样式），默认 2.5s 自动消失。
// 用法：const { flash, node } = useToast();  …  flash('已保存');  …  在 JSX 里放 {node}
// 取代此前散落在各页的 alert()、页底灰字、行内小字，样式与时长保持一致。
export function useToast(duration = 2500) {
  const [msg, setMsg] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flash = useCallback((m: string) => {
    setMsg(m);
    if (timer.current) clearTimeout(timer.current);
    if (m) timer.current = setTimeout(() => setMsg(''), duration);
  }, [duration]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const node = msg ? <div className="todo-hint">{msg}</div> : null;
  return { flash, node };
}

/**
 * 全局兜底提示：请求层（api/index.ts）在「请求根本没成功」（断网 / 5xx）时调它。
 *
 * 存在的理由：后台大量加载调用是 `.catch(() => {})`，失败后页面会渲染成
 * 「这一栏没有订单」「今天没有可售商品，先去商品管理上架」—— 店主会真的以为没有订单而漏做。
 * 逐页加错误态改动面太大（44 处），这里先统一给一个看得见的反馈；页面级空态可后续细化。
 * 业务错误（4xx 带 code）不走这里：各页自己 flash，避免弹两次。
 */
type GlobalToastFn = (m: string) => void;
let globalToastFn: GlobalToastFn | null = null;
let lastGlobalToastAt = 0;

export function setGlobalToast(fn: GlobalToastFn | null) {
  globalToastFn = fn;
}

export function notifyGlobalToast(m: string) {
  const now = Date.now();
  if (now - lastGlobalToastAt < 3000) return; // 一次页面初始化会并发多个请求，别刷屏
  lastGlobalToastAt = now;
  globalToastFn?.(m);
}

export default useToast;
