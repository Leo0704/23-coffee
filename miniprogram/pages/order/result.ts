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
      // 已支付的单才算真正攒到分
      const earned = order.status >= 2 ? Math.floor((order.paidAmount || order.finalAmount || 0) / 100) : 0;
      let sub = '';
      if (m.canRedeem) sub = '已可兑换任意咖啡';
      else if (m.pointsToRedeem > 0) sub = `再攒 ${m.pointsToRedeem} 分换一杯咖啡`;
      if (m.toNextCouponCents > 0) sub += (sub ? ' · ' : '') + `距 3 元券还差 ¥${m.toNextCouponYuan}`;
      let tip = '';
      if (earned <= 0 && m.points != null) tip = `当前积分 ${m.points}`;
      if (earned <= 0 && sub) tip += (tip ? ' · ' : '') + sub;
      this.setData({ earnedPoints: earned, pointsSub: sub, memberTip: tip });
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
          // 留在成功页展示积分反馈，不立即跳走
          this.loadOrder();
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
