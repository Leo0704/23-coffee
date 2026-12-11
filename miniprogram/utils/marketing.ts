/**
 * 营销公共参数（首页活动位、分享文案、钩子开关、会员门槛）的进程内缓存。
 *
 * 首页、分享、确认页都要用，同一会话里 5 分钟内只拉一次；拉失败返回兜底值，
 * 页面照常渲染（营销位缺席不该挡住点单）。
 */
import { api } from '../services/api';
import { logWarn } from './log';

export type MarketingHome = {
  banners: Array<{ image: string; title?: string; subtitle?: string; link?: string }>;
  shareTitle: string;
  shareImage: string;
  lotteryEnabled: boolean;
  newcomerLotteryMode: number; // 0 关闭 / 1 仅好友邀请 / 2 所有新人
  inviteeBonusCups: number;
  memberThresholdCents: number;
  orderOffCents: number;
  freeCupCapCents: number;
};

export const MARKETING_FALLBACK: MarketingHome = {
  banners: [],
  shareTitle: '',
  shareImage: '',
  lotteryEnabled: false,
  newcomerLotteryMode: 0,
  inviteeBonusCups: 0,
  memberThresholdCents: 10000,
  orderOffCents: 200,
  freeCupCapCents: 3000,
};

const TTL_MS = 5 * 60 * 1000;
let cache: MarketingHome | null = null;
let cachedAt = 0;
let inflight: Promise<MarketingHome> | null = null;

export function getMarketingHome(force = false): Promise<MarketingHome> {
  if (!force && cache && Date.now() - cachedAt < TTL_MS) return Promise.resolve(cache);
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const d: any = await api.getMarketingHome();
      cache = { ...MARKETING_FALLBACK, ...(d || {}), banners: Array.isArray(d?.banners) ? d.banners : [] };
      cachedAt = Date.now();
      return cache as MarketingHome;
    } catch (e) {
      logWarn('marketing', '营销参数加载失败，用兜底值', e);
      return cache || MARKETING_FALLBACK;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** 同步读缓存（分享回调必须同步返回，拿不到就用兜底） */
export function peekMarketingHome(): MarketingHome {
  return cache || MARKETING_FALLBACK;
}

/** 分 → 元（整数不带小数） */
export const yuanText = (cents: any): string => {
  const v = Number(cents) || 0;
  return v % 100 === 0 ? String(v / 100) : (v / 100).toFixed(2);
};

/** 活动位/通知跳转：tab 页用 switchTab，其余 navigateTo；非法路径忽略 */
const TAB_PAGES = ['/pages/index/index', '/pages/shop/shop', '/pages/order/list', '/pages/profile/profile'];
export function openLink(link?: string) {
  const url = String(link || '').trim();
  if (!url || url.indexOf('/pages/') !== 0) return;
  const path = url.split('?')[0];
  if (TAB_PAGES.indexOf(path) >= 0) {
    wx.switchTab({ url: path });
  } else {
    wx.navigateTo({ url, fail: (e: any) => logWarn('marketing', '活动跳转失败', e) });
  }
}
