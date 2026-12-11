/**
 * 分享文案与路径的统一出口。
 *
 * 为什么要抽出来：全端原先只有 `profile` / `member` 两页做了分享，而「拉新返券」机制
 * （分享带 `?invite=` → 新用户登录绑定推荐人 → 发券）**后端早就做好了**——
 * 顾客在商品页/首页想分享时却没有入口，等于把已经建好的拉新通道锁死在「我的」里。
 *
 * 这里统一处理两件容易各写各的事：
 *   1. **邀请码透传**：能读到本地登录用户就自动带上 `invite=xxx`；未登录则退回不带参数的路径，分享照常可用；
 *   2. **会话分享**（`onShareAppMessage`，带 path）与**朋友圈分享**（`onShareTimeline`，只带 query）的字段差异
 *      —— 朋友圈没有 path，只能带当前页的 query，混用会导致朋友圈打开就白屏。
 */
import { logWarn } from './log';
import { track } from './track';
import { peekMarketingHome } from './marketing';

/** 本地登录用户信息里的邀请码；未登录或后端未下发时返回空串 */
export function myInviteCode(): string {
  try {
    const u: any = wx.getStorageSync('userInfo');
    return (u && u.invitationCode) || '';
  } catch (e) {
    logWarn('share', '读取邀请码失败，本次分享不带邀请码', e);
    return '';
  }
}

/** 把邀请码并进已有 query（没有则新建）；拿不到邀请码时原样返回 */
function mergeInvite(query: string): string {
  const code = myInviteCode();
  if (!code) return query;
  return query ? `${query}&invite=${code}` : `invite=${code}`;
}

/**
 * 会话分享（转发给好友/群）。
 * @param path     目标页路径，必须带前导 `/`，例如 `/pages/product/product?id=3`
 * @param imageUrl 自定义分享图；不传则用页面截图（商品页传主图转化最好）
 */
export function makeShare(title: string, path: string, imageUrl?: string) {
  const sep = path.indexOf('?') >= 0 ? '&' : '?';
  const code = myInviteCode();
  const msg: { title: string; path: string; imageUrl?: string } = {
    title,
    path: code ? `${path}${sep}invite=${code}` : path,
  };
  if (imageUrl) msg.imageUrl = imageUrl;
  track('share', { channel: 'chat', path: path.split('?')[0], invite: code ? 1 : 0 });
  return msg;
}

/**
 * 首页（拉新落地页）分享：文案/图优先用后台「营销中心」配置；没配则按当前钩子自动带利益点，
 * 让收到卡片的人一眼看到「点进来有什么好处」。
 */
export function homeShareTitle(): string {
  const m = peekMarketingHome();
  if (m.shareTitle) return m.shareTitle;
  if (m.inviteeBonusCups > 0) return `送你一杯：入会首杯免费，再多送 ${m.inviteeBonusCups} 杯 · 23COFFEE`;
  if (m.newcomerLotteryMode > 0) return '23COFFEE 新人首单抽奖，最高免单 · 来一杯？';
  return '23COFFEE · 手作甜与咖啡，来一杯？';
}

export function makeHomeShare() {
  const m = peekMarketingHome();
  return makeShare(homeShareTitle(), '/pages/index/index', m.shareImage || undefined);
}

export function makeHomeTimeline() {
  const m = peekMarketingHome();
  return makeTimeline(homeShareTitle(), '', m.shareImage || undefined);
}

/**
 * 朋友圈分享。注意：朋友圈**只能带当前页的 query**（没有 path 字段），
 * 所以这里只接受 query，页面路径由微信自动取当前页。
 */
export function makeTimeline(title: string, query = '', imageUrl?: string) {
  const msg: { title: string; query: string; imageUrl?: string } = {
    title,
    query: mergeInvite(query),
  };
  if (imageUrl) msg.imageUrl = imageUrl;
  track('share', { channel: 'timeline' });
  return msg;
}
