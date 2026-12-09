import { useEffect } from 'react';
import { useBlocker } from 'react-router-dom';

/**
 * 长表单离开保护：SPA 路由切换用 useBlocker，浏览器关闭/刷新用 beforeunload。
 * 只在 dirty 时拦截；保存成功后调用方把 dirty 置 false 即可放行。
 */
export function useUnsavedGuard(dirty: boolean, message = '有未保存的修改，确定离开吗？') {
  const blocker = useBlocker(dirty);

  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm(message)) blocker.proceed();
    else blocker.reset();
  }, [blocker, message]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);
}
