/**
 * 统一日志出口。
 *
 * 为什么需要它：项目里大量「尽力而为」的操作（埋点、预取、字体加载、缓存写入…）失败时
 * 不该打断用户，但**也不该无声无息**——线上真出问题时，没有日志等于无从排查。
 *
 * 输出到两个地方：
 *   1. 微信实时日志（`wx.getRealtimeLogManager`）—— 用户反馈问题时可在
 *      「小程序后台 → 运维中心 → 实时日志」按用户/时间检索到；
 *   2. console —— 开发者工具与真机调试时直接可见。
 */

let rt: any = null;
try {
  rt = typeof wx !== 'undefined' && (wx as any).getRealtimeLogManager
    ? (wx as any).getRealtimeLogManager()
    : null;
} catch {
  rt = null; // 低版本基础库没有该 API，静默降级
}

function stringify(v: any): string {
  if (v instanceof Error) return `${v.name}: ${v.message}`;
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function write(level: 'info' | 'warn' | 'error', scope: string, args: any[]) {
  const line = args.map(stringify).join(' ');
  // 实时日志带 scope，便于在小程序后台按模块筛选
  try {
    if (rt) {
      const fn = rt[level] || rt.info;
      fn && fn.call(rt, `[${scope}] ${line}`);
    }
  } catch {
    /* 日志本身失败绝不能再抛错 */
  }
  try {
    (console as any)[level](`[${scope}]`, ...args);
  } catch {
    /* 同上 */
  }
}

/** 常规信息（进房、关键分支走向） */
export const logInfo = (scope: string, ...args: any[]) => write('info', scope, args);
/** 可恢复的异常：功能降级了，但用户还能继续用 */
export const logWarn = (scope: string, ...args: any[]) => write('warn', scope, args);
/** 明确的错误：需要人工关注 */
export const logError = (scope: string, ...args: any[]) => write('error', scope, args);
