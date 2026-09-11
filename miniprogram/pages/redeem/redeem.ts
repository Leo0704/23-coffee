import { api } from '../../services/api';
import { isLocalDev } from '../../config';
import { logWarn } from '../../utils/log';

const app = getApp<IAppOption>();

Page({
  data: {
    items: [] as any[],
    points: 0,
    isLogin: false,
    busy: false,
    resultOpen: false,
    result: null as any,
    // 接口失败标记：不区分「加载失败」与「还没上架」，会把网络故障说成商城空着
    loadError: false,
  },

  onShow() {
    const token = wx.getStorageSync('token');
    this.setData({ isLogin: !!token });
    if (token) this.loadPoints();
    this.loadItems();
  },

  async loadPoints() {
    try {
      const me: any = await api.getMe();
      this.setData({ points: me?.points || 0 });
    } catch (e) { logWarn('redeem', '积分加载失败', e); }
  },

  async loadItems() {
    try {
      const items = (await api.redeemItems()) || [];
      this.setData({ items, loadError: false });
    } catch (e) {
      logWarn('redeem', '兑换商品加载失败', e);
      this.setData({ loadError: true });
    }
  },

  onGoLogin() {
    // 登录：微信失败时（本地缺 Secret）给调试登录
    wx.login({
      success: async (res: any) => {
        if (!res.code) return;
        try {
          const data: any = await api.wxLogin(res.code);
          app.setLogin(data.token, data.userInfo);
          this.setData({ isLogin: true });
          this.loadPoints();
          wx.showToast({ title: '登录成功' });
        } catch (e) {
          // 微信登录失败是预期内分支（本地缺 Secret 时必现），级别降到 warn 即可定位
          logWarn('redeem', '微信登录失败', e);
          if (isLocalDev) {
            wx.showModal({
              title: '微信登录不可用',
              content: '是否用调试账号进入？',
              confirmText: '调试登录',
              success: (r: any) => { if (r.confirm) this.onDevLogin(); },
            });
          }
        }
      },
      fail: () => {
        if (isLocalDev) {
          wx.showModal({ title: '微信登录不可用', content: '是否用调试账号进入？', confirmText: '调试登录', success: (r: any) => { if (r.confirm) this.onDevLogin(); } });
        } else {
          wx.showToast({ title: '登录失败，请重试', icon: 'none' });
        }
      },
    });
  },

  async onDevLogin() {
    try {
      const data: any = await api.devLogin();
      app.setLogin(data.token, data.userInfo);
      this.setData({ isLogin: true });
      this.loadPoints();
    } catch (e) { logWarn('redeem', '调试登录失败', e); }
  },

  onRedeem(e: any) {
    if (!this.data.isLogin) { this.onGoLogin(); return; }
    const id = Number(e.currentTarget.dataset.id);
    const it = this.data.items.find((x: any) => x.id === id);
    if (!it) return;
    if (this.data.points < it.pointsCost) {
      wx.showToast({ title: `积分不足，还差 ${it.pointsCost - this.data.points} 分`, icon: 'none' });
      return;
    }
    wx.showModal({
      title: '确认兑换',
      content: `用 ${it.pointsCost} 积分兑换「${it.productName}${it.specName ? '（' + it.specName + '）' : ''}」？兑换后即时出取货码，到店核销。`,
      confirmText: '兑换',
      success: async (r) => {
        if (!r.confirm) return;
        if (this.data.busy) return;
        this.setData({ busy: true });
        try {
          const res: any = await api.doRedeem(id);
          this.setData({ result: res, resultOpen: true, points: res.pointsLeft });
          this.loadItems();
        } catch (err: any) {
          wx.showToast({ title: err?.message || '兑换失败', icon: 'none' });
        } finally {
          this.setData({ busy: false });
        }
      },
    });
  },

  closeResult() {
    this.setData({ resultOpen: false });
  },

  goOrders() {
    this.setData({ resultOpen: false });
    wx.switchTab({ url: '/pages/order/list' });
  },
  goPoints() {
    wx.navigateTo({ url: '/pages/points/points' });
  },
  goShop() {
    wx.switchTab({ url: '/pages/shop/shop' });
  },
});
