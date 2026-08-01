import { api } from '../../services/api';

const app = getApp<IAppOption>();

Page({
  data: {
    isLogin: false,
    user: null as any,
  },

  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 3 });
    const token = wx.getStorageSync('token');
    const userInfo = wx.getStorageSync('userInfo');
    if (token && userInfo) {
      this.setData({ isLogin: true, user: userInfo });
    } else {
      this.setData({ isLogin: false, user: null });
    }
  },

  onLogin() {
    wx.login({
      success: async (res: any) => {
        if (res.code) {
          try {
            const data: any = await api.wxLogin(res.code);
            app.setLogin(data.token, data.userInfo);
            this.setData({ isLogin: true, user: data.userInfo });
            wx.showToast({ title: '欢迎回来' });
          } catch (e) {
            wx.showToast({ title: '登录失败', icon: 'none' });
          }
        }
      },
    });
  },

  onOrders() {
    wx.navigateTo({ url: '/pages/order/list' });
  },

  onAddresses() {
    wx.navigateTo({ url: '/pages/address/address' });
  },

  onCoupons() {
    wx.navigateTo({ url: '/pages/coupons/coupons' });
  },

  onNotify() {
    wx.navigateTo({ url: '/pages/notify/notify' });
  },

  onContact() {
    wx.showToast({ title: '可在首页拨打店主电话', icon: 'none' });
  },

  onShareAppMessage() {
    return {
      title: '送你一份手作甜',
      path: '/pages/index/index',
    };
  },
});
