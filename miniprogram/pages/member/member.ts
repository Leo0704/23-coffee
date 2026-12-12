import { api } from '../../services/api';
import { ERR } from '../../utils/error-code';
import { wxPay, pollAfterPay } from '../../utils/pay';
import { makeShare, makeTimeline } from '../../utils/share';
import { performLogin } from '../../utils/login';
import { formatDateTime, formatMoneySmart } from '../../utils/format';
import { refreshUnreadBadge } from '../../utils/badge';
import { track } from '../../utils/track';

const app = getApp<IAppOption>();

const yuan = (cents: any) => {
  const v = Number(cents) || 0;
  return v % 100 === 0 ? String(v / 100) : (v / 100).toFixed(2);
};

Page({
  data: {
    isLogin: false,
    member: null as any,
    memberError: false,
    // 充值（档位就渲染在本页「充值入会」卡里，不再另开重复的半屏弹层）
    tiers: [] as any[],
    tiersLoading: true,
    rechargeBusy: false,
    selectedTierId: 0,
    selectedTierAmountText: '0',
    rechargeBenefitText: '',
    showRechargeSheet: false,
    showGiftSheet: false,
    showBalanceSheet: false,
    balanceLoading: false,
    balanceLogs: [] as any[],
    rulesOpen: false,
    gameplay: [] as any[],
    showLottery: false,
    // 后端算好的会员参数（页面不写死 100 / 2 / 30）
    benefitText: {
      threshold: '100',
      off: '2',
      cap: '30',
    },
  },

  onLoad(options: any) {
    if (options && options.recharge === '1') this._pendingRecharge = true;
  },

  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 3 });
    refreshUnreadBadge(tb);
    track('recharge_view');
    const token = wx.getStorageSync('token');
    this.setData({ isLogin: !!token });
    if (token) this.loadMember();
    else this.setData({ member: null });
    api.rechargeTiers().then((tiers: any) => {
      this.setData({ tiers: Array.isArray(tiers) ? tiers : [], tiersLoading: false });
      this.refreshTierTags();
      this.syncSelectedTier();
    }).catch(() => this.setData({ tiers: [], tiersLoading: false }));
    this.loadLotteryStatus();
    try {
      if (wx.getStorageSync('member:pendingRecharge')) {
        wx.removeStorageSync('member:pendingRecharge');
        this._pendingRecharge = true;
      }
    } catch {}
    this.maybeScrollToTiers();
  },

  async loadLotteryStatus() {
    try {
      const st: any = await api.getLotteryStatus();
      this.setData({ showLottery: !!(st && st.enabled && (st.playable ?? st.poolCount > 0)) });
    } catch {
      this.setData({ showLottery: false });
    }
  },

  async loadMember() {
    try {
      const member: any = await api.getMember();
      member.pendingGifts = (member.pendingGifts || []).map((gift: any) => ({
        ...gift,
        timeText: gift.createdAt ? formatDateTime(gift.createdAt) : '',
      }));
      this.setData({
        member,
        memberError: false,
        benefitText: {
          threshold: yuan(member?.memberThresholdCents),
          off: yuan(member?.orderOffCents),
          cap: yuan(member?.freeCupCapCents),
        },
      });
      this.refreshTierTags();
      this.syncSelectedTier();
    } catch {
      this.setData({ memberError: true });
    }
  },

  onLogin() {
    performLogin({
      app,
      succeed: () => {
        this.setData({ isLogin: true });
        this.loadMember();
        this.maybeScrollToTiers();
      },
      devLogin: () => this.onDevLogin(),
    });
  },

  async onDevLogin() {
    try {
      const data: any = await api.devLogin();
      app.setLogin(data.token, data.userInfo);
      this.setData({ isLogin: true });
      this.loadMember();
      wx.showToast({ title: '已用调试账号登录' });
      this.maybeScrollToTiers();
    } catch {
      wx.showToast({ title: '调试登录失败', icon: 'none' });
    }
  },

  onLottery() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/lottery/lottery' });
  },

  // 玩法说明是独立介绍页（会员中心只管账户：余额/抽奖机会/充值/邀请）
  // 玩法说明：demo 的内联折叠展开（文案以后端 gameplay 为准，拉不到用本地兜底四条；member-intro 独立页保留作分享落地）
  onPlay() {
    this.toggleRules();
  },

  toggleRules() {
    const open = !this.data.rulesOpen;
    this.setData({ rulesOpen: open });
    if (open) this.loadGameplay();
  },

  async loadGameplay() {
    if (this.data.gameplay.length) return;
    try {
      const r: any = await api.getMemberGameplay();
      if (Array.isArray(r?.gameplay) && r.gameplay.length) this.setData({ gameplay: r.gameplay });
    } catch { /* 拉不到就用 wxml 里的本地兜底条目 */ }
  },

  refreshTierTags() {
    const m: any = this.data.member;
    const th = Number(m?.memberThresholdCents || 10000);
    let tagged = false;
    const tiers = (this.data.tiers || []).map((t: any) => {
      const unlock = !tagged && !m?.isMember && Number(t.amount) >= th;
      if (unlock) tagged = true;
      return { ...t, _unlockTag: unlock };
    });
    this.setData({ tiers });
  },

  benefitTextFor(tier: any): string {
    if (!tier) return '';
    const th = Number(this.data.member?.memberThresholdCents || 10000);
    const amtY = yuan(tier.amount || 0);
    if (!this.data.member?.isMember && Number(tier.amount) >= th) {
      return `本次充值 ¥${amtY}：成为永久会员，第一杯免费；之后会员每杯便宜 ¥${this.data.benefitText.off}。`;
    }
    return `本次充值 ¥${amtY}，金额全部进入余额。`;
  },

  syncSelectedTier() {
    const tiers = this.data.tiers || [];
    if (!tiers.length) return;
    const cur = tiers.find((t: any) => t.id === this.data.selectedTierId) || tiers[0];
    this.setData({
      selectedTierId: cur.id,
      selectedTierAmountText: yuan(cur.amount || 0),
      rechargeBenefitText: this.benefitTextFor(cur),
    });
  },

  onSelectTier(e: any) {
    const id = Number(e.currentTarget.dataset.id);
    const tier = (this.data.tiers || []).find((t: any) => t.id === id);
    this.setData({ selectedTierId: id });
    if (tier) this.setData({ selectedTierAmountText: yuan(tier.amount || 0), rechargeBenefitText: this.benefitTextFor(tier) });
  },

  onRechargeBtn() {
    if (this.data.rechargeBusy) return;
    if (!this.data.isLogin) { this.onRecharge(); return; }
    if (!this.data.selectedTierId) { wx.showToast({ title: '先选一个充值档位', icon: 'none' }); return; }
    this.setData({ showRechargeSheet: true });
  },

  onCloseRechargeSheet() { this.setData({ showRechargeSheet: false }); },
  onSheetStop() {},

  onConfirmRecharge() {
    if (this.data.rechargeBusy) return;
    this.setData({ showRechargeSheet: false });
    this.doRecharge(this.data.selectedTierId);
  },

  onGiftStrip() { this.setData({ showGiftSheet: true }); },
  onCloseGiftSheet() { this.setData({ showGiftSheet: false }); },

  onBalanceDetail() {
    if (!this.data.isLogin) { this.onLogin(); return; }
    this.setData({ showBalanceSheet: true });
    this.loadBalanceLogs();
  },

  onCloseBalanceSheet() { this.setData({ showBalanceSheet: false }); },

  async loadBalanceLogs() {
    this.setData({ balanceLoading: true });
    try {
      const d: any = await api.getBalanceLogs(1, 20);
      const TYPE_TEXT: any = { 1: '充值到账', 2: '余额消费', 3: '退款返还', 4: '余额调整', 5: '抽奖返现', 6: '奖金扣回' };
      this.setData({
        balanceLogs: (d?.list || []).map((r: any) => ({
          ...r,
          _label: TYPE_TEXT[Number(r.type)] || r.remark || '余额变动',
          _timeText: r.createdAt ? formatDateTime(r.createdAt) : '',
          _amountText: `${Number(r.amount) >= 0 ? '+' : '−'}¥${formatMoneySmart(Math.abs(Number(r.amount) || 0))}`,
        })),
      });
    } catch {
      this.setData({ balanceLogs: [] });
      wx.showToast({ title: '明细加载失败，请重试', icon: 'none' });
    } finally {
      this.setData({ balanceLoading: false });
    }
  },

  onAddresses() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/address/address' });
  },

  onContact() {
    api.getShop(1).then((shop: any) => {
      if (shop?.contactPhone) wx.makePhoneCall({ phoneNumber: shop.contactPhone });
      else wx.showToast({ title: '店主还没留电话', icon: 'none' });
    }).catch(() => wx.showToast({ title: '店主还没留电话', icon: 'none' }));
  },

  onNotify() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/notify/notify' });
  },

  onAssetCup() {
    wx.setStorageSync('menu:pendingMode', 'dine');
    wx.switchTab({ url: '/pages/menu/menu' });
  },

  // 充值入口分两种：点中了某一档（带 data-id）→ 直接走微信支付，微信付款页本身就是确认；
  // 没选档的入口（顶部「充值 ›」、外部 ?recharge=1 跳入）→ 只滚到本页档位卡，让用户在同一份列表里选一次。
  // 以前前者也会先弹一层半屏、再在半屏里重选一次，页面档位与弹层档位是同一份 tiers 渲染了两遍。
  onRecharge(e?: any) {
    if (!this.data.isLogin) {
      this._pendingRecharge = true;
      wx.showModal({
        title: '登录后即可充值',
        content: `充${this.data.benefitText?.threshold || '100'}元成会员（永久有效），第一杯免费。现在去登录？`,
        confirmText: '去登录',
        cancelText: '先看看',
        success: (r) => {
          if (r.confirm) this.onLogin();
          else { this._pendingRecharge = false; this.scrollToTiers(); }
        },
        fail: () => { this._pendingRecharge = false; },
      });
      return;
    }
    if (Number(e?.currentTarget?.dataset?.id)) { this.onSelectTier(e); this.setData({ showRechargeSheet: true }); return; }
    this.scrollToTiers();
  },

  scrollToTiers() {
    wx.pageScrollTo({ selector: '#mb-tiers', duration: 300, fail: () => {} });
  },

  maybeScrollToTiers() {
    if (this._pendingRecharge) {
      this._pendingRecharge = false;
      this.scrollToTiers();
    }
  },

  async doRecharge(tierId: number) {
    if (this.data.rechargeBusy) return;
    this.setData({ rechargeBusy: true });
    if (!this.data.isLogin) { this.setData({ rechargeBusy: false }); this.onRecharge(); return; }
    const me: any = await api.getMe().catch(() => null);
    if (me && !me.phone) {
      this.setData({ rechargeBusy: false });
      wx.showModal({
        title: '需先绑定手机号',
        content: '充值需实名到你的会员账户，请先在“我的”页一键绑定手机号。',
        showCancel: false,
        success: () => wx.navigateTo({ url: '/pages/profile/profile' }),
      });
      return;
    }
    try {
      track('recharge_click', { tierId });
      const wasMember = !!this.data.member?.isMember;
      const tier = (this.data.tiers || []).find((t: any) => Number(t.id) === tierId);
      const unlocks = !wasMember && !!tier && Number(tier.amount) >= Number(this.data.member?.memberThresholdCents || 10000);
      const rc: any = await api.createRecharge(tierId);
      const pay: any = await api.payRecharge(rc.rechargeId);
      if (!pay?.payParams?.package) throw new Error('pay params empty');

      const pollPaid = () => {
        this._poll = pollAfterPay(
          () =>
            api.myRecharges().then((d: any) => {
              const hit = (d?.list || []).find((x: any) => x.id === rc.rechargeId);
              return !!(hit && Number(hit.status) === 2);
            }),
          {
            onConfirmed: () => {
              track('recharge_success', { tierId, amount: tier ? Number(tier.amount) : 0, unlock: unlocks ? 1 : 0 });
              wx.showToast({ title: unlocks ? '充值成功，第一杯免费已到账' : '充值成功，已到账', icon: 'success' });
              this.loadMember();
            },
            onGiveUp: () => {
              wx.showToast({ title: '支付结果确认中，可稍后在充值记录查看', icon: 'none' });
              this.loadMember();
            },
          },
        );
      };

      wxPay(pay.payParams, { onSuccess: pollPaid, onFail: pollPaid });
    } catch (err: any) {
      wx.showToast({ title: (err?.code === ERR.PHONE_VERIFICATION_FAILED ? '请先绑定手机号' : '充值失败，请重试'), icon: 'none' });
    } finally {
      this.setData({ rechargeBusy: false });
    }
  },

  /** 邀请文案：后台开了双向奖励就说「你们都得」，收到卡片的人更愿意点 */
  inviteTitle(): string {
    const th = this.data.benefitText?.threshold || '100';
    const bonus = Number(this.data.member?.inviteeBonusCups) || 0;
    return bonus > 0
      ? `送你一杯：充${th}元入会，首杯免费再多送${bonus}杯 · 23COFFEE`
      : `23COFFEE 会员：充${th}元，第一杯免费！`;
  },

  onShareAppMessage() {
    // 落地页统一是首页（那里有邀请落地卡）；makeShare 自动带邀请码并记分享埋点
    return makeShare(this.inviteTitle(), '/pages/index/index');
  },
  onShareTimeline() {
    return makeTimeline(this.inviteTitle());
  },

  onUnload() {
    this._poll?.cancel();
  },
});
