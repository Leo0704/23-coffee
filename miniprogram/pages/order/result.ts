import { api } from '../../services/api';
import { askSubscribe } from '../../utils/subscribe';

Page({
  data: {
    orderId: 0,
    order: null as any,
    paying: false,
    memberTip: '',
    earnedPoints: 0,
    pointsSub: '',
    needPay: true,
    balance: 0,
    canPayByBalance: false,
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
      this.loadMemberTip(order);
    } catch {}
  },

  async loadMemberTip(order: any) {
    try {
      const m: any = await api.getMember();
      const balance = m.balance || 0;
      // 余额支付按钮：仅待付款、金额>0、且余额够整单时才显示
      const canPayByBalance = order.status === 1 && (order.finalAmount || 0) > 0 && balance >= (order.finalAmount || 0);
      // 已支付的单才算真正攒到分
      const earned = order.status >= 2 ? Math.floor((order.paidAmount || order.finalAmount || 0) / 100) : 0;
      let sub = '';
      if (m.toNextCouponCents > 0) sub = `距 3 元券还差 ¥${m.toNextCouponYuan}`;
      let tip = '';
      if (earned <= 0 && m.points != null) tip = `当前积分 ${m.points}`;
      if (earned <= 0 && sub) tip += (tip ? ' · ' : '') + sub;
      this.setData({ earnedPoints: earned, pointsSub: sub, memberTip: tip, balance, canPayByBalance });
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

  onPayBalance() {
    if (this.data.paying) return;
    const order: any = this.data.order;
    const yuan = ((order?.finalAmount || 0) / 100).toFixed(2);
    wx.showModal({
      title: '余额支付',
      content: `用余额支付本单 ¥${yuan}？`,
      confirmText: '确认支付',
      success: async (res: any) => {
        if (!res.confirm) return;
        this.setData({ paying: true });
        try {
          await api.payOrderWithBalance(this.data.orderId);
          wx.showToast({ title: '支付成功' });
          this.loadOrder();
        } catch (e: any) {
          wx.showToast({ title: e?.message || '支付失败，请稍后重试', icon: 'none' });
        } finally {
          this.setData({ paying: false });
        }
      },
    });
  },

  onViewDetail() {
    wx.redirectTo({ url: '/pages/order/detail?id=' + this.data.orderId });
  },
});
