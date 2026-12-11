import { api } from '../../services/api';
import { refreshUnreadBadge } from '../../utils/badge';
import { makeHomeShare, makeHomeTimeline } from '../../utils/share';
import { performLogin } from '../../utils/login';
import { getMarketingHome, openLink, yuanText, MarketingHome } from '../../utils/marketing';
import { track } from '../../utils/track';
import { logWarn } from '../../utils/log';

const app = getApp<IAppOption>();

type Hook = { kind: 'newcomer' | 'member' | 'login'; title: string; desc: string; go: string };

/**
 * 首页 = 运营页 + 拉新落地页：
 *   活动位（后台配置）→ 邀请落地卡（好友送了什么）→ 我的权益 → 新人/入会钩子 → 点单入口。
 * 所有营销数据拉失败都不挡点单入口。
 */
Page({
  data: {
    banners: [] as any[],
    isLogin: false,
    summary: null as any,
    balanceText: '0',
    giftCount: 0,
    benefitTip: '',
    hook: null as Hook | null,
    invite: null as any,
    thresholdText: '100',
    shareCta: '♡ 分享给好朋友',
  },

  onLoad(options: any) {
    const invite = options?.invite || options?.invitationCode;
    if (invite) wx.setStorageSync('pendingInvite', invite);
  },

  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 0 });
    refreshUnreadBadge(tb);
    track('home_view');
    this.refresh();
  },

  async refresh() {
    const isLogin = !!wx.getStorageSync('token');
    this.setData({ isLogin });
    const [mk, summary] = await Promise.all([
      getMarketingHome(),
      isLogin ? api.getMember().catch((e: any) => { logWarn('home', '会员信息加载失败', e); return null; }) : Promise.resolve(null),
    ]);
    const s: any = summary;
    const giftCount = s?.pendingGifts?.length || 0;
    let benefitTip = '';
    if (s?.lotteryTickets > 0) benefitTip = `你有 ${s.lotteryTickets} 次抽奖还没用，每抽必有奖 →`;
    else if (s?.freeCups > 0) benefitTip = `你有 ${s.freeCups} 杯免费，下单时勾选就能免一杯 →`;
    else if (giftCount > 0) benefitTip = '有礼品待领取，到店亮出会员中心给咖啡师看 →';
    this.setData({
      banners: mk.banners || [],
      summary: s,
      balanceText: yuanText(s?.balance || 0),
      giftCount,
      benefitTip,
      thresholdText: yuanText(mk.memberThresholdCents),
      hook: this.pickHook(mk, isLogin, s),
      shareCta: mk.inviteeBonusCups > 0 && s?.isMember ? '♡ 邀好友入会，你们都得免费杯' : '♡ 分享给好朋友',
    });
    this.loadInvite(mk, isLogin, s);
  },

  /** 只挑一条最该说的话：新人礼 > 入会；会员不打扰 */
  pickHook(mk: MarketingHome, isLogin: boolean, s: any): Hook | null {
    const th = yuanText(mk.memberThresholdCents);
    const off = yuanText(mk.orderOffCents);
    const newcomerOpen = mk.lotteryEnabled && mk.newcomerLotteryMode === 2;
    let hook: Hook | null = null;
    if (!isLogin) {
      hook = newcomerOpen
        ? { kind: 'login', title: '新人首单送 1 次抽奖', desc: '每抽必有奖，红包进余额，最高免单', go: '登录参与' }
        : { kind: 'login', title: `充 ¥${th} 成会员，第一杯免费`, desc: `每杯便宜 ¥${off}，每单还能抽奖`, go: '登录看看' };
    } else if (s && !s.isMember) {
      hook = s.newcomerLotteryEligible
        ? { kind: 'newcomer', title: '你的新人礼：首单送 1 次抽奖', desc: '付款后就能抽，每抽必有奖，最高免单', go: '去点单' }
        : { kind: 'member', title: `充 ¥${th} 成会员，第一杯免费`, desc: `每杯便宜 ¥${off} · 每单抽奖最高免单`, go: '去看看' };
    }
    if (hook) track(hook.kind === 'member' ? 'member_cta_view' : 'newcomer_banner_view', { from: 'home', kind: hook.kind });
    return hook;
  },

  /** 邀请落地：未登录带邀请码进来，或已登录但还没入会的被邀请人 */
  async loadInvite(mk: MarketingHome, isLogin: boolean, s: any) {
    const code = wx.getStorageSync('pendingInvite');
    const showable = (!isLogin && !!code) || (isLogin && s && s.invited && !s.isMember);
    if (!showable) {
      if (this.data.invite) this.setData({ invite: null });
      return;
    }
    let info: any = wx.getStorageSync('inviteFrom') || null;
    if (code && (!info || info.code !== code)) {
      try {
        const r: any = await api.getInviter(code);
        info = r && r.valid ? { ...r, code } : null;
        if (info) wx.setStorageSync('inviteFrom', info);
      } catch (e) {
        logWarn('home', '邀请人信息加载失败', e);
      }
    }
    if (!info) return;
    // 奖励口径以当前配置为准（缓存的是旧值时也不误导）
    const invite = { ...info, inviteeBonusCups: mk.inviteeBonusCups, newcomerLottery: mk.lotteryEnabled && mk.newcomerLotteryMode > 0 };
    // 已登录但已经下过单的被邀请人：新人抽奖已经用掉，不再承诺
    if (isLogin && s && !s.newcomerLotteryEligible) invite.newcomerLottery = false;
    if (!this.data.invite) track('invite_landing_view', { logged: isLogin ? 1 : 0 });
    this.setData({ invite });
  },

  onLogin(after?: () => void) {
    performLogin({
      app,
      succeed: () => {
        this.refresh();
        if (after) after();
      },
    });
  },

  onBanner(e: any) {
    const idx = Number(e.currentTarget.dataset.idx);
    const b = (this.data.banners || [])[idx];
    if (!b) return;
    track('home_banner_click', { idx, link: b.link || '' });
    openLink(b.link);
  },

  onInviteAccept() {
    track('invite_accept_click', { logged: this.data.isLogin ? 1 : 0 });
    if (!this.data.isLogin) {
      this.onLogin();
      return;
    }
    wx.navigateTo({ url: '/pages/menu/menu?mode=pickup' });
  },

  onHook() {
    const h = this.data.hook;
    if (!h) return;
    if (h.kind === 'member') track('member_cta_click', { from: 'home' });
    if (h.kind === 'login') {
      this.onLogin();
      return;
    }
    if (h.kind === 'newcomer') {
      wx.switchTab({ url: '/pages/shop/shop' });
      return;
    }
    wx.navigateTo({ url: '/pages/member-intro/member-intro' });
  },

  onBenefit(e: any) {
    const to = e.currentTarget.dataset.to;
    track('benefit_card_click', { to });
    if (to === 'cup') wx.switchTab({ url: '/pages/shop/shop' });
    else if (to === 'lottery') wx.navigateTo({ url: '/pages/lottery/lottery' });
    else wx.navigateTo({ url: '/pages/member/member' });
  },

  onBenefitTip() {
    const s = this.data.summary || {};
    if (s.lotteryTickets > 0) wx.navigateTo({ url: '/pages/lottery/lottery' });
    else if (s.freeCups > 0) wx.switchTab({ url: '/pages/shop/shop' });
    else wx.navigateTo({ url: '/pages/member/member' });
  },

  onOrder(e: any) {
    const mode = e.currentTarget.dataset.mode || 'pickup';
    track('home_cta_click', { mode });
    wx.navigateTo({ url: `/pages/menu/menu?mode=${mode}` });
  },

  // 首页是分享落地页：带邀请码，新用户登录即绑定推荐人；文案/图走后台营销配置
  onShareAppMessage() {
    return makeHomeShare();
  },
  onShareTimeline() {
    return makeHomeTimeline();
  },
});
