import { api } from '../../services/api';
import { logWarn } from '../../utils/log';
import { refreshUnreadBadge } from '../../utils/badge';
import { makeHomeShare, makeHomeTimeline } from '../../utils/share';
import { getMarketingHome } from '../../utils/marketing';
import { performLogin } from '../../utils/login';

const app = getApp<IAppOption>();

Page({
  data: {
    isLogin: false,
    user: null as any,
    member: null as any,
    phone: '',
    needPhone: false,
    showLottery: false,
    benefitText: { threshold: '100', off: '2' },
  },

  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 3 });
    refreshUnreadBadge(tb);
    const token = wx.getStorageSync('token');
    const userInfo = wx.getStorageSync('userInfo');
    if (token && userInfo) {
      this.setData({ isLogin: true, user: userInfo });
      this.loadMember();
      this.loadPhone();
    } else {
      this.setData({ isLogin: false, user: null, member: null, phone: '', needPhone: false });
    }
    this.loadLotteryStatus();
  },

  // 抽奖活动开着才显示入口，关了彻底隐藏
  async loadLotteryStatus() {
    try {
      const st: any = await api.getLotteryStatus();
      this.setData({ showLottery: !!(st && st.enabled && (st.playable ?? st.poolCount > 0)) });
    } catch {
      this.setData({ showLottery: false });
    }
  },

  // 账号是否绑了手机号（脱敏展示），决定要不要显示一键绑定入口
  async loadPhone() {
    try {
      const me: any = await api.getMe();
      this.setData({ phone: me.phone || '', needPhone: !me.phone });
    } catch (e) { logWarn('profile', '手机号状态加载失败', e); }
  },

  // 微信一键获取手机号：返回 code 交给后端换真实手机号，本地不留任何敏感信息
  onGetPhone(e: any) {
    const code = e.detail?.code;
    if (!code) return; // 用户取消授权，不算失败，不打扰
    api.bindPhone(code)
      .then(() => {
        wx.showToast({ title: '手机号绑定成功', icon: 'success' });
        this.loadPhone();
      })
      .catch((e) => logWarn('profile', '手机号绑定失败', e));
  },

  async loadMember() {
    try {
      const member: any = await api.getMember();
      const yuanText = (cents: any) => {
        const n = Number(cents) || 0;
        return String(n / 100);
      };
      this.setData({
        member,
        benefitText: {
          threshold: yuanText(member?.memberThresholdCents),
          off: yuanText(member?.orderOffCents),
        },
      });
      // 同步本地 userInfo 里的邀请码（分享带新用）
      const user = { ...(this.data.user || {}), invitationCode: member.invitationCode };
      this.setData({ user });
      app.setLogin(wx.getStorageSync('token'), user);
    } catch (e) { logWarn('profile', '会员信息加载失败', e); }
  },

  onLogin() {
    if (this.data.isLogin) return;
    performLogin({
      app,
      succeed: () => this.loadMember(),
      devLogin: () => this.onDevLogin(),
    });
  },

  // 本地调试登录：走后端 /auth/dev-login（后端生产环境会拒绝）
  async onDevLogin() {
    try {
      const data: any = await api.devLogin();
      app.setLogin(data.token, data.userInfo);
      this.setData({ isLogin: true, user: data.userInfo });
      this.loadMember();
      wx.showToast({ title: '已用调试账号登录' });
    } catch {
      wx.showToast({ title: '调试登录失败', icon: 'none' });
    }
  },

  onOrders() {
    wx.switchTab({ url: '/pages/order/list' });
  },

  // 会员中心（充值/免费杯/抽奖券集中在这一页）
  onRecharge() {
    if (!this.data.isLogin) return this.onLogin();
    wx.setStorageSync('member:pendingRecharge', '1');
    wx.switchTab({ url: '/pages/member/member' });
  },
  onLottery() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/lottery/lottery' });
  },
  onMemberCenter() {
    if (!this.data.isLogin) { this.onLogin(); return; }
    wx.switchTab({ url: '/pages/member/member' });
  },

  onAddresses() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/address/address' });
  },

  onNotify() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/notify/notify' });
  },

  onContact() {
    api.getShop(1).then((shop: any) => {
      if (shop?.contactPhone) wx.makePhoneCall({ phoneNumber: shop.contactPhone });
      else wx.showToast({ title: '店主还没留电话', icon: 'none' });
    }).catch(() => wx.showToast({ title: '店主还没留电话', icon: 'none' }));
  },

  onLogout() {
    wx.showModal({
      title: '退出登录',
      content: '确定要退出当前账号吗？',
      success: (res) => {
        if (!res.confirm) return;
        // 先调后端注销会话，再清本地登录态；接口失败也不阻塞退出
        api.logout().catch((e) => logWarn('profile', '注销会话失败（不阻塞退出）', e));
        (getApp() as any)?.logout?.();
        this.setData({ isLogin: false, user: null, member: null });
        // 已退出就没有「我的消息」了，红点必须立刻消失（否则会一直亮到下次切 tab）
        refreshUnreadBadge((this as any).getTabBar && (this as any).getTabBar(), true);
        wx.showToast({ title: '已退出', icon: 'success' });
      },
    });
  },

  // 分享统一落到首页（有邀请落地卡），文案/图走后台营销配置；makeShare 会自动带邀请码
  onShareAppMessage() {
    return makeHomeShare();
  },
  onShareTimeline() {
    return makeHomeTimeline();
  },
  onLoad() {
    getMarketingHome(); // 预热分享文案（分享回调必须同步返回）
  },
});
