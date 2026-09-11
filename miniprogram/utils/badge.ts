/**
 * 自定义 tabBar 的未读红点。
 *
 * 为什么需要它：消息中心（`pages/notify`）能看到未读，但顾客**不点进「我的」就永远不知道有消息**——
 * 后端 `GET /notifications/unread-count` 早就有了，前端一直没接。这里把它接到 tabBar 红点上。
 *
 * 两个细节：
 *   1. **节流**：tab 切换很频繁（每次 onShow 都会调），5 秒内重复请求直接跳过，避免把接口当心跳打；
 *   2. **失败不清零**：拉取失败时保留原红点，只记日志——把红点误清掉等于漏消息，比多显示一会儿更糟。
 */
import { api } from '../services/api';
import { logWarn } from './log';

const THROTTLE_MS = 5000;
let lastFetchAt = 0;
let inflight: Promise<number | null> | null = null;

/** 让下一次刷新忽略节流（读完消息后用，红点立刻消失） */
export function invalidateUnreadBadge() {
  lastFetchAt = 0;
}

/**
 * 拉取未读数并同步到 tabBar 红点。
 *
 * @param tabBar 页面里 `this.getTabBar()` 的返回值；非 tab 页或低版本基础库下可能是 undefined，直接跳过
 * @param force  忽略节流（例如刚读完消息要立刻消红点）
 */
export function refreshUnreadBadge(tabBar: any, force = false) {
  if (!tabBar || typeof tabBar.setData !== 'function') return;
  // 未登录没有「我的消息」概念，清掉红点且不发请求
  if (!wx.getStorageSync('token')) {
    tabBar.setData({ unread: 0 });
    return;
  }
  const now = Date.now();
  if (!force && now - lastFetchAt < THROTTLE_MS) return;
  lastFetchAt = now;

  if (!inflight) {
    inflight = api
      .unreadCount()
      .then((r: any) => Number(r?.count) || 0)
      .catch((e) => {
        logWarn('badge', '未读数获取失败，保留原红点', e);
        return null;
      })
      .then((n) => {
        inflight = null;
        return n;
      });
  }
  inflight.then((n) => {
    if (n !== null) tabBar.setData({ unread: n });
  });
}
