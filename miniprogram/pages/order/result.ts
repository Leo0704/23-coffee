import { api } from '../../services/api';
import { askSubscribe } from '../../utils/subscribe';

Page({
  data: {
    orderId: 0,
    order: null as any,
    paying: false,
    needPay: true,
  },

  onLoad(options: any) {
    this.setData({ orderId: options.id });
    this.loadOrder();
  },

  async loadOrder() {
    try {
      const order: any = await api.getOrder(this.data.orderId);
      const needPay = order.status === 1 && (order.finalAmount || 0) > 0;
      this.setData({ order, needPay });
    } catch {}
  },

  async onPay() {
    if (this.data.paying) return;
    this.setData({ paying: true });
    try {
      await askSubscribe();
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
          this.loadOrder();
          // 状态翻转靠微信异步回调：轮询几秒直到非待付，避免「已付却仍显示待付款/可重付」
          let n = 0;
          const waitPaid = () => {
            api.getOrder(this.data.orderId).then((o: any) => {
              if (o && Number(o.status) !== 1) { this.loadOrder(); return; }
              n += 1;
              if (n < 8) setTimeout(waitPaid, 1000);
            }).catch(() => { n += 1; if (n < 8) setTimeout(waitPaid, 1000); });
          };
          waitPaid();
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
