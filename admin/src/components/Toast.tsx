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

export default useToast;
