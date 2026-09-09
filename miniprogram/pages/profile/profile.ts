import { api } from '../../services/api';
import { isLocalDev } from '../../config';

const app = getApp<IAppOption>();

Page({
  data: {
    isLogin: false,
    user: null as any,
    phone: '',
    needPhone: false,
  },

  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 3 });
    const token = wx.getStorageSync('token');
    const userInfo = wx.getStorageSync('userInfo');
    if (token && userInfo) {
      this.setData({ isLogin: true, user: userInfo });
      this.loadPhone();
    } else {
      this.setData({ isLogin: false, user: null, phone: '', needPhone: false });
    }
  },

  // 账号是否绑了手机号（脱敏展示），决定要不要显示一键绑定入口
  async loadPhone() {
    try {
      const me: any = await api.getMe();
      this.setData({ phone: me.phone || '', needPhone: !me.phone });
    } catch {}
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
      .catch(() => {});
  },

  onMember() {
    wx.navigateTo({ url: '/pages/member/center' });
  },

  onLogin() {
    if (this.data.isLogin) return;
    wx.login({
      success: async (res: any) => {
        if (res.code) {
          try {
            const data: any = await api.wxLogin(res.code);
            app.setLogin(data.token, data.userInfo);
            this.setData({ isLogin: true, user: data.userInfo });
            this.loadPhone();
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
      this.loadPhone();
      wx.showToast({ title: '已用调试账号登录' });
    } catch {
      wx.showToast({ title: '调试登录失败', icon: 'none' });
    }
  },

  onOrders() {
    wx.switchTab({ url: '/pages/order/list' });
  },

  onAddresses() {
    wx.navigateTo({ url: '/pages/address/address' });
  },

  onNotify() {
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
        api.logout().catch(() => {});
        (getApp() as any)?.logout?.();
        this.setData({ isLogin: false, user: null });
        wx.showToast({ title: '已退出', icon: 'success' });
      },
    });
  },

  onShareAppMessage() {
    return {
      title: '送你一份手作甜 · 23COFFEE',
      path: '/pages/index/index',
    };
  },
});
