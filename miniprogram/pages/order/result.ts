import { api } from '../../services/api';
import { askSubscribe, prefetchSubscribeTemplates } from '../../utils/subscribe';
import { wxPay, pollAfterPay } from '../../utils/pay';
import { logWarn } from '../../utils/log';
import { track } from '../../utils/track';

Page({
  data: {
    orderId: 0,
    order: null as any,
    paying: false,
    memberTip: '',
    memberLoaded: false,
    isMember: false,
    lotteryTickets: 0,
    memberThresholdCents: 10000,
    orderOffCents: 200,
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
      order._paidAmount = order.paidAmount == null ? (order.finalAmount || 0) : order.paidAmount;
      this.setData({ order, needPay });
      // 付款成功只报一次（轮询/重进会多次 loadOrder）
      if (Number(order.status) >= 2 && Number(order.status) < 9 && !this._paidTracked) {
        this._paidTracked = true;
        track('pay_success', { orderId: order.id, amount: order._paidAmount || 0 });
      }
      this.loadMemberTip(order);
    } catch (e) { logWarn('order', '订单详情加载失败', e); }
  },

  async loadMemberTip(order: any) {
    try {
      const m: any = await api.getMember();
      const balance = m.balance || 0;
      // 余额支付按钮：仅待付款、金额>0、且余额够整单时才显示。
      // 会员立减/免杯已在下单时算进 finalAmount，支付环节不再打折。
      const payable = order.finalAmount || 0;
      const canPayByBalance = order.status === 1 && payable > 0 && balance >= payable;
      this.setData({
        memberTip: '',
        balance,
        canPayByBalance,
        memberLoaded: true,
        isMember: !!m.isMember,
        lotteryTickets: m.lotteryTickets || 0,
        memberThresholdCents: m.memberThresholdCents || 10000,
        orderOffCents: m.orderOffCents || 200,
      });
      if (!m.isMember && !(m.lotteryTickets > 0) && Number(order.status) >= 2 && !this._ctaTracked) {
        this._ctaTracked = true;
        track('member_cta_view', { from: 'order_result' });
      }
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

  onGoLottery() {
    track('lottery_cta_click', { from: 'order_result' });
    wx.navigateTo({ url: '/pages/lottery/lottery' });
  },

  onGoMember() {
    track('member_cta_click', { from: 'order_result' });
    wx.navigateTo({ url: '/pages/member/member' });
  },

  _paidTracked: false,
  _ctaTracked: false,

  onViewDetail() {
    wx.redirectTo({ url: '/pages/order/detail?id=' + this.data.orderId });
  },

  onUnload() {
    // 取消支付结果轮询：页面销毁后不再回调 setData（报告 P2-10）
    this._poll?.cancel();
  },
});
