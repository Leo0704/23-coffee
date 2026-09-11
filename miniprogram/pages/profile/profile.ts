import { api } from '../../services/api';
import { isLocalDev } from '../../config';
import { logWarn } from '../../utils/log';
import { refreshUnreadBadge } from '../../utils/badge';
import { makeTimeline } from '../../utils/share';

const app = getApp<IAppOption>();

Page({
  data: {
    isLogin: false,
    user: null as any,
    member: null as any,
    phone: '',
    needPhone: false,
    showLottery: false,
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
      this.setData({ showLottery: !!(st && st.enabled && st.poolCount > 0) });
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
      // 生日显示简短化：1990-01-15 → 生日 1月15日；未填则引导文案短句
      const b = member?.birthday;
      let _birthText = '领生日礼';
      if (b) {
        const parts = String(b).split('-');
        _birthText = parts.length === 3 ? `生日 ${Number(parts[1])}月${Number(parts[2])}日` : String(b);
      }
      this.setData({ member: { ...member, _birthText } });
      // 同步本地 userInfo 里的积分
      const user = { ...(this.data.user || {}), points: member.points, invitationCode: member.invitationCode };
      this.setData({ user });
      app.setLogin(wx.getStorageSync('token'), user);
    } catch (e) { logWarn('profile', '会员信息加载失败', e); }
  },

  onLogin() {
    if (this.data.isLogin) return;
    wx.login({
      success: async (res: any) => {
        if (res.code) {
          try {
            const invite = wx.getStorageSync('pendingInvite') || undefined;
            const data: any = await api.wxLogin(res.code, invite);
            if (invite) wx.removeStorageSync('pendingInvite');
            app.setLogin(data.token, data.userInfo);
            this.setData({ isLogin: true, user: data.userInfo });
            this.loadMember();
            wx.showToast({ title: data.isNewUser ? '欢迎加入23COFFEE' : '欢迎回来' });
          } catch (e) {
            wx.showToast({ title: '登录失败', icon: 'none' });
            // 本地开发连不上微信（缺 Secret）时，提供调试登录进入登录态预览
            if (isLocalDev) {
              wx.showModal({
                title: '微信登录不可用',
                content: '本地调试未配置微信密钥，是否用“调试账号”进入？（仅本地环境可用）',
                confirmText: '调试登录',
                success: (r: any) => { if (r.confirm) this.onDevLogin(); },
              });
            }
          }
        }
      },
      fail: () => {
        if (isLocalDev) {
          wx.showModal({
            title: '微信登录不可用',
            content: '本地调试未配置微信密钥，是否用“调试账号”进入？（仅本地环境可用）',
            confirmText: '调试登录',
            success: (r: any) => { if (r.confirm) this.onDevLogin(); },
          });
        } else {
          wx.showToast({ title: '登录失败', icon: 'none' });
        }
      },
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

  // 进入会员中心（与点单页“会员权益”同一页面：积分/优惠券/充值/生日/抽奖集中）
  // 会员中心卡四宫格：各自直达对应页
  // 去积分商城
  onRedeemMall() {
    if (!this.data.isLogin) { this.onLogin(); return; }
    wx.navigateTo({ url: '/pages/redeem/redeem' });
  },
  onPoints() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/points/points' });
  },
  onCoupons() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/coupons/coupons' });
  },
  onLottery() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/lottery/lottery' });
  },
  // 生日礼：直接弹日期选择，选完保存，不用进会员中心
  onBirthdayPick(e: any) {
    if (!this.data.isLogin) return this.onLogin();
    const date = e.detail?.value;
    if (!date) return;
    const m = this.data.member || {};
    if (m.birthday && (m.birthdayModifyCount ?? 0) >= 1) {
      wx.showToast({ title: '生日已设置且不可再改', icon: 'none' });
      return;
    }
    api.setBirthday(date)
      .then((mm: any) => {
        this.setData({ member: { ...(this.data.member || {}), ...(mm || {}), birthday: mm?.birthday || date } });
        wx.showToast({ title: '生日已保存', icon: 'success' });
      })
      .catch(() => wx.showToast({ title: '保存失败', icon: 'none' }));
  },

  onMemberCenter() {
    if (!this.data.isLogin) { this.onLogin(); return; }
    wx.navigateTo({ url: '/pages/member/member' });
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

  onShareAppMessage() {
    const code = this.data.member?.invitationCode || this.data.user?.invitationCode || '';
    return {
      title: '送你一份手作甜 · 23COFFEE',
      path: code ? `/pages/index/index?invite=${code}` : '/pages/index/index',
    };
  },
  onShareTimeline() {
    return makeTimeline('送你一份手作甜 · 23COFFEE');
  },
});
