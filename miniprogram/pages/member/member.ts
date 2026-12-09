import { api } from '../../services/api';
import { ERR } from '../../utils/error-code';
import { wxPay, pollAfterPay } from '../../utils/pay';
import { makeTimeline } from '../../utils/share';
import { logWarn } from '../../utils/log';
import { performLogin } from '../../utils/login';
import { formatDateTime } from '../../utils/format';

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
    showLottery: false,
    rulesOpen: false,
    // 后端算好的会员参数（页面不写死 100 / 2 / 30）
    benefitText: {
      threshold: '100',
      off: '2',
      cap: '30',
    },
    rules: [] as any[],
  },

  onLoad(options: any) {
    if (options && options.recharge === '1') this._pendingRecharge = true;
  },

  onShow() {
    const token = wx.getStorageSync('token');
    this.setData({ isLogin: !!token });
    if (token) this.loadMember();
    else this.setData({ member: null });
    this.applyRules();
    api.rechargeTiers().then((tiers: any) => {
      this.setData({ tiers: Array.isArray(tiers) ? tiers : [], tiersLoading: false });
    }).catch(() => this.setData({ tiers: [], tiersLoading: false }));
    this.loadLotteryStatus();
    this.maybeScrollToTiers();
  },

  // 会员玩法卡：后端下发文案（门槛/立减/封顶都是实时配置）
  async applyRules() {
    try {
      const pub: any = await api.getMemberGameplay();
      if (Array.isArray(pub?.gameplay) && pub.gameplay.length) this.setData({ rules: pub.gameplay });
    } catch (e) { logWarn('member', '玩法卡片加载失败', e); }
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

  toggleRules() {
    this.setData({ rulesOpen: !this.data.rulesOpen });
  },

  // 充值入口分两种：点中了某一档（带 data-id）→ 直接走微信支付，微信付款页本身就是确认；
  // 没选档的入口（顶部「充值 ›」、外部 ?recharge=1 跳入）→ 只滚到本页档位卡，让用户在同一份列表里选一次。
  // 以前前者也会先弹一层半屏、再在半屏里重选一次，页面档位与弹层档位是同一份 tiers 渲染了两遍。
  onRecharge(e?: any) {
    if (!this.data.isLogin) {
      this._pendingRecharge = true;
      wx.showModal({
        title: '登录后即可充值',
        content: '单笔充值满门槛即成为会员（永久），送 1 杯免费饮品。现在去登录？',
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
    if (Number(e?.currentTarget?.dataset?.id)) { this.doRecharge(e); return; }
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

  async doRecharge(e: any) {
    const tierId = Number(e.currentTarget.dataset.id);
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
        success: () => wx.switchTab({ url: '/pages/profile/profile' }),
      });
      return;
    }
    try {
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
              wx.showToast({ title: '充值成功，免费杯已到账', icon: 'success' });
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

  onShareAppMessage() {
    const code = this.data.member?.invitationCode || '';
    return {
      title: '23COFFEE 会员：充 100 送免费一杯，老带新再送一杯',
      path: code ? `/pages/index/index?invite=${code}` : '/pages/member/member',
    };
  },
  onShareTimeline() {
    return makeTimeline('23COFFEE 会员：充 100 送免费一杯，老带新再送一杯');
  },

  onUnload() {
    this._poll?.cancel();
  },
});
