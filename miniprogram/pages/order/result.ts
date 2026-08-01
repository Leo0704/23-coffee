import { api } from '../../services/api';

Page({
  data: {
    orderId: 0,
    order: null as any,
    paying: false,
  },

  onLoad(options: any) {
    this.setData({ orderId: options.id });
    this.loadOrder();
  },

  async loadOrder() {
    try {
      const order: any = await api.getOrder(this.data.orderId);
      this.setData({ order });
    } catch {}
  },

  async onPay() {
    if (this.data.paying) return;
    this.setData({ paying: true });
    try {
      // 先向后端取微信支付参数（后端会生成预支付单），拿到再调起支付
      const res: any = await api.payOrder(this.data.orderId);
      const p = res.payParams;
      if (!p || !p.package) throw new Error('pay params empty');
      wx.requestPayment({
        timeStamp: p.timeStamp,
        nonceStr: p.nonceStr,
        package: p.package,
        signType: p.signType || 'MD5',
        paySign: p.paySign,
        success: () => {
          wx.showToast({ title: '订好啦！期待吗？' });
          setTimeout(() => wx.redirectTo({ url: '/pages/order/detail?id=' + this.data.orderId }), 800);
        },
        fail: () => {
          wx.showToast({ title: '支付已取消', icon: 'none' });
        },
      });
    } catch {
      wx.showToast({ title: '支付发起失败，请稍后重试', icon: 'none' });
    } finally {
      this.setData({ paying: false });
    }
  },

  onViewDetail() {
    wx.redirectTo({ url: '/pages/order/detail?id=' + this.data.orderId });
  },
});