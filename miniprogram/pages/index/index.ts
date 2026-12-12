import { api } from '../../services/api';
import { refreshUnreadBadge } from '../../utils/badge';
import { makeHomeShare, makeHomeTimeline } from '../../utils/share';
import { performLogin } from '../../utils/login';
import { getMarketingHome, openLink, yuanText, MarketingHome } from '../../utils/marketing';
import { addToCart } from '../../utils/cart';
import { formatMoneySmart } from '../../utils/format';
import { track } from '../../utils/track';
import { logWarn } from '../../utils/log';

const app = getApp<IAppOption>();

/**
 * 首页 = demo 橱窗：杯贴主视觉 → 去点单 →（活动位，有配置才出）→ 今日推荐 → 会员小票 → 再来一杯。
 * 邀请落地卡只对带邀请码进来的访客出；新人钩子只对未入会的人出。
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
    invite: null as any,
    thresholdText: '100',
    shareCta: '♡ 把这家店分享给朋友',
    // demo 橱窗新增：营业状态条 / 今日推荐 / 会员小票文案 / 上次喝了
    openPillText: '23COFFEE · 手作甜与咖啡',
    todayPicks: [] as any[],
    todayHeadSpan: '热销推荐',
    ticketText: '登录看你的免费杯和抽奖机会',
    again: null as any,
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

  // 「再来一杯」要还原的购物车行（规格/温度/豆子/日期），不进 data 只留页面实例上
  _againCart: null as any,

  async refresh() {
    const isLogin = !!wx.getStorageSync('token');
    this.setData({ isLogin });
    const [mk, summary, shop, products, lastOrders] = await Promise.all([
      getMarketingHome(),
      isLogin ? api.getMember().catch((e: any) => { logWarn('home', '会员信息加载失败', e); return null; }) : Promise.resolve(null),
      api.getShop(1).catch(() => null),
      api.getShopProducts(1).catch(() => []),
      isLogin ? api.listOrders({ status: '8', page: 1, pageSize: 1 }).catch(() => null) : Promise.resolve(null),
    ]);
    const s: any = summary;
    const giftCount = s?.pendingGifts?.length || 0;
    let benefitTip = '';
    if (s?.lotteryTickets > 0) benefitTip = `你有 ${s.lotteryTickets} 次抽奖还没用，每抽必有奖 →`;
    else if (s?.freeCups > 0) benefitTip = `你有 ${s.freeCups} 杯免费，下单时勾选就能免一杯 →`;
    else if (giftCount > 0) benefitTip = '有礼品待领取，到店亮出会员中心给咖啡师看 →';
    // 会员小票文案：登录了看真实资产，没登录引导登录（不编造 demo 的写死数字）
    const ticketText = !isLogin
      ? '登录看你的免费杯和抽奖机会'
      : [
          (s?.freeCups || 0) > 0 ? `${s.freeCups} 杯免费` : null,
          (s?.lotteryTickets || 0) > 0 ? `${s.lotteryTickets} 次抽奖还没用` : null,
          giftCount > 0 ? `${giftCount} 份礼品待领` : null,
        ].filter(Boolean).join(' · ') || '充 ¥100 成会员，第一杯免费';
    this.setData({
      banners: mk.banners || [],
      summary: s,
      balanceText: yuanText(s?.balance || 0),
      giftCount,
      benefitTip,
      thresholdText: yuanText(mk.memberThresholdCents),
      shareCta: mk.inviteeBonusCups > 0 && s?.isMember ? '♡ 邀好友入会，你们都得免费杯' : '♡ 把这家店分享给朋友',
      openPillText: this.openPillText(shop),
      todayPicks: this.pickToday(products),
      todayHeadSpan: (products || []).some((p: any) => Number(p.isRecommend) === 1) ? '店长推荐' : '热销推荐',
      ticketText,
    });
    this.buildAgain(lastOrders);
    this.loadInvite(mk, isLogin, s);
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
    wx.setStorageSync('menu:pendingMode', 'dine');
    wx.switchTab({ url: '/pages/menu/menu' });
  },

  openPillText(shop: any): string {
    if (!shop) return '23COFFEE · 手作甜与咖啡';
    if (Number(shop.status) === 2) return '本店暂时休息';
    if (Number(shop.status) !== 1) return '本店已暂停营业';
    const close = (() => {
      const v = shop.pickupEnd;
      if (!v) return '20:00';
      const m = String(v instanceof Date ? v.toISOString() : v).match(/(\d{2}):(\d{2})/);
      return m ? `${m[1]}:${m[2]}` : '20:00';
    })();
    return `今日营业中 · ${close} 打烊`;
  },

  /** 今日推荐两款：优先后台勾选的今日推荐（isRecommend），不足 2 款再按销量补位；
   *  星期限定标签由分类 weekday 推导。后定价/图片全走商品接口。 */
  pickToday(products: any[]): any[] {
    const list = (products || []).filter((p: any) => Number(p.isActive) !== 0);
    const recs = list.filter((p: any) => Number(p.isRecommend) === 1);
    const fill = list.filter((p: any) => Number(p.isRecommend) !== 1)
      .sort((a: any, b: any) => (Number(b.salesCount) || 0) - (Number(a.salesCount) || 0) || (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0));
    const picked = [...recs, ...fill].slice(0, 2);
    const W = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return picked.map((p: any) => {
      const prices = (Array.isArray(p.specConfig) ? p.specConfig : []).map((s: any) => Number(s?.price)).filter((n: number) => n > 0);
      const cents = prices.length ? Math.min(...prices) : Number(p.basePrice) || 0;
      const wd = p.categoryRel?.weekday;
      return {
        id: p.id,
        name: p.name || '',
        desc: p.description || '',
        image: (Array.isArray(p.mainImages) && p.mainImages[0]) || '',
        priceText: formatMoneySmart(cents),
        tagText: wd != null ? `${W[Number(wd)]}限定` : (Number(p.isRecommend) === 1 ? '店长推荐' : (Number(p.salesCount) > 0 ? '热销推荐' : '今日推荐')),
      };
    });
  },

  /** 上次喝了：最近一单已完成单的第一件，还原规格做展示并存好可直接加购的购物车行 */
  buildAgain(lastOrders: any) {
    const ord = (lastOrders?.list || [])[0];
    const it = ord?.items?.[0];
    if (!ord || !it) { this._againCart = null; if (this.data.again) this.setData({ again: null }); return; }
    const snap = it.productSnapshot || {};
    const tempText = Number(it.temp) === 1 ? '热' : Number(it.temp) === 2 ? '冰' : '';
    const msg = String(it.customOptions?.message || '');
    const parts = [it.specName || '', tempText && !msg.includes(tempText) ? tempText : '', msg].filter(Boolean);
    const mode = Number(ord.serveType) === 1 ? 'dine' : Number(ord.serveType) === 3 ? 'delivery' : 'pickup';
    const nowD = new Date();
    const todayLocal = `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, '0')}-${String(nowD.getDate()).padStart(2, '0')}`;
    const ordDate = ord.pickupDate ? String(ord.pickupDate).slice(0, 10) : '';
    const keepDate = ordDate && ordDate >= todayLocal ? ordDate : undefined;
    this._againCart = {
      shopId: Number(ord.shopId) || 1,
      mode,
      item: {
        productId: it.productId, name: snap.name || '', specName: it.specName || '', qty: it.qty || 1,
        unitPrice: it.unitPrice, price: it.unitPrice, subtotal: it.subtotal,
        customOptions: it.customOptions || {}, temp: it.temp || 0, bean: it.bean || 0,
        beanName: it.beanName || '', freeCupEligible: 0,
        ...(keepDate ? { pickupDate: keepDate, pickupTimeStart: ord._pickupStart || undefined, pickupTimeEnd: ord._pickupEnd || undefined } : {}),
      },
    };
    this.setData({ again: { name: snap.name || '上次那杯', specText: parts.join(' · '), image: (Array.isArray(snap.mainImages) && snap.mainImages[0]) || '' } });
  },

  onGoOrder() {
    track('home_cta_click', { mode: 'dine' });
    wx.setStorageSync('menu:pendingMode', 'dine');
    wx.switchTab({ url: '/pages/menu/menu' });
  },

  onTodayProduct(e: any) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/product/product?id=${id}&shopId=1&mode=dine` });
  },

  onTicket() {
    if (!this.data.isLogin) { this.onLogin(); return; }
    wx.switchTab({ url: '/pages/member/member' });
  },

  onAgain() {
    const a = this._againCart;
    if (!a) return;
    track('reorder_click', { from: 'home' });
    addToCart(a.shopId, a.mode as any, a.item);
    wx.setStorageSync('menu:pendingMode', a.mode);
    wx.switchTab({ url: '/pages/menu/menu' });
    wx.showToast({ title: '已按上次的加入购物车', icon: 'none' });
  },

  // 首页是分享落地页：带邀请码，新用户登录即绑定推荐人；文案/图走后台营销配置
  onShareAppMessage() {
    return makeHomeShare();
  },
  onShareTimeline() {
    return makeHomeTimeline();
  },
});
