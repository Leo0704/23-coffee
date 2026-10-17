import { api } from '../../services/api';
import { askSubscribe, prefetchSubscribeTemplates } from '../../utils/subscribe';
import { wxPay, pollAfterPay } from '../../utils/pay';
import { logWarn } from '../../utils/log';

Page({
  data: {
    orderId: 0,
    order: null as any,
    paying: false,
    memberTip: '',
    earnedPoints: 0,
    needPay: true,
    balance: 0,
    canPayByBalance: false,
  },

  onLoad(options: any) {
    this.setData({ orderId: options.id });
    // 预取订阅模板 ID（askSubscribe 必须在点击的同步栈里调，见 utils/subscribe.ts）
    prefetchSubscribeTemplates();
    this.loadOrder();
  },

  async loadOrder() {
    try {
      const order: any = await api.getOrder(this.data.orderId);
      const needPay = order.status === 1 && (order.finalAmount || 0) > 0;
      this.setData({ order, needPay });
      this.loadMemberTip(order);
    } catch (e) { logWarn('order', '订单详情加载失败', e); }
  },

  async loadMemberTip(order: any) {
    try {
      const m: any = await api.getMember();
      const balance = m.balance || 0;
      // 余额支付按钮：仅待付款、金额>0、且余额够整单时才显示。
      // 会员 9 折用户实际按折后扣款（后端 pay-balance 接口负责），预检用同一口径：
      // 折后应付 = finalAmount × discountRate（无折扣时 discountRate 为空按原价）
      const rate = m.discountRate != null ? Number(m.discountRate) : 1;
      const payable = Math.round((order.finalAmount || 0) * rate);
      const canPayByBalance = order.status === 1 && payable > 0 && balance >= payable;
      // 已支付的单才算真正攒到分
      const earned = order.status >= 2 ? Math.floor((order.paidAmount || order.finalAmount || 0) / 100) : 0;
      let tip = '';
      if (earned <= 0 && m.points != null) tip = `当前积分 ${m.points}`;
      this.setData({ earnedPoints: earned, memberTip: tip, balance, canPayByBalance });
    } catch (e) { logWarn('order', '会员信息加载失败（不影响订单展示）', e); }
  },

  async onPay() {
    if (this.data.paying) return;
    this.setData({ paying: true });
    try {
      await askSubscribe();
      const res: any = await api.payOrder(this.data.orderId);
      const started = wxPay(res?.payParams, {
        onSuccess: () => {
          wx.showToast({ title: '订好啦！期待吗？' });
          // 状态翻转靠微信异步回调：轮询几秒直到非待付，避免「已付却仍显示待付款/可重付」
          // 返回句柄挂页面，onUnload 取消（页面销毁后不再回调）
          this._poll = pollAfterPay(
            () => api.getOrder(this.data.orderId).then((o: any) => !!o && Number(o.status) !== 1),
            { onConfirmed: () => this.loadOrder(), onGiveUp: () => this.loadOrder() },
          );
        },
        onFail: (_err, cancelled) => {
          wx.showToast({ title: cancelled ? '支付已取消' : '支付失败，可在订单里继续付', icon: 'none' });
        },
      });
      if (!started) wx.showToast({ title: '支付未拉起，请在订单里继续付', icon: 'none' });
    } catch (e: any) {
      logWarn('order', '支付发起失败', e);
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

  onUnload() {
    // 取消支付结果轮询：页面销毁后不再回调 setData（报告 P2-10）
    this._poll?.cancel();
  },
});
