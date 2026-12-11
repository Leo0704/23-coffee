/**
 * 前端埋点：钩子的曝光/点击/转化事件，后台「营销中心」按事件聚合成漏斗。
 *
 * 设计取舍：
 *  - **永远不影响业务**：任何失败都吞掉（只记日志），不弹 toast、不重试轰炸；
 *  - **攒批上报**：全局 POST 限流是每 IP 每分钟 60 次，逐条上报会挤占下单/支付额度。
 *    这里攒到 10 条或 8 秒一批，小程序切后台时立刻冲一次；
 *  - **未登录也能统计**：本地生成一次性 anonId；有登录凭证时后端会自动识别 userId。
 *
 * 事件名约定（与后台中文映射一致，新增事件请同步 admin 营销中心的标签表）：
 *  home_view / home_banner_click / home_cta_click / benefit_card_click / newcomer_banner_view
 *  invite_landing_view / invite_accept_click / menu_view / product_view / checkout_view
 *  member_cta_view / member_cta_click / recharge_view / recharge_click / recharge_success
 *  pay_success / lottery_view / lottery_draw / share
 */
import { baseUrl as configBaseUrl } from '../config';
import { logWarn } from './log';

type TrackEvent = { event: string; page?: string; props?: Record<string, any>; ts: number };

const FLUSH_SIZE = 10;
const FLUSH_DELAY_MS = 8000;
const MAX_QUEUE = 100; // 断网时最多攒这么多，超了丢最早的，避免内存无限涨

let queue: TrackEvent[] = [];
let timer: any = null;
let anonIdCache = '';

function anonId(): string {
  if (anonIdCache) return anonIdCache;
  try {
    let id = wx.getStorageSync('track:anonId');
    if (!id) {
      id = `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
      wx.setStorageSync('track:anonId', id);
    }
    anonIdCache = id;
  } catch (e) {
    anonIdCache = `a${Date.now().toString(36)}`;
  }
  return anonIdCache;
}

function currentPage(): string {
  try {
    const pages = getCurrentPages();
    const p: any = pages[pages.length - 1];
    return (p && p.route) || '';
  } catch (e) {
    return '';
  }
}

/** 记一条事件（同步返回，不阻塞调用方） */
export function track(event: string, props?: Record<string, any>) {
  try {
    queue.push({ event, page: currentPage(), props, ts: Date.now() });
    if (queue.length > MAX_QUEUE) queue = queue.slice(queue.length - MAX_QUEUE);
    if (queue.length >= FLUSH_SIZE) {
      flushTrack();
    } else if (!timer) {
      timer = setTimeout(flushTrack, FLUSH_DELAY_MS);
    }
  } catch (e) {
    logWarn('track', '埋点入队失败', e);
  }
}

/** 立刻上报（App onHide 时调用） */
export function flushTrack() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!queue.length) return;
  const batch = queue.slice(0, 30);
  queue = queue.slice(batch.length);
  let base = configBaseUrl;
  let token = '';
  try {
    const app: any = getApp();
    base = (app && app.globalData && app.globalData.baseUrl) || configBaseUrl;
    token = (app && app.globalData && app.globalData.token) || wx.getStorageSync('token') || '';
  } catch (e) {
    /* getApp 在极早期可能拿不到，用默认值 */
  }
  const header: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) header.Authorization = 'Bearer ' + token;
  wx.request({
    url: base + '/track',
    method: 'POST',
    data: { anonId: anonId(), events: batch },
    header,
    timeout: 8000,
    fail: (err: any) => {
      // 网络失败放回队首，下次一起报；只放回一次的量，避免无限堆积
      queue = batch.concat(queue).slice(0, MAX_QUEUE);
      logWarn('track', '埋点上报失败，下次重试', err);
    },
  });
  if (queue.length) timer = setTimeout(flushTrack, FLUSH_DELAY_MS);
}
