import { api } from '../../services/api';
import { ORDER_STATUS, STAGE_LABEL, formatMoney, relativeTime } from '../../utils/format';

Page({
  data: {
    order: null as any,
    progress: [] as any[],
    rating: 5,
    reviewContent: '',
    submittingReview: false,
  },

  onLoad(options: any) {
    this.orderId = Number(options.id);
    this.loadData();
  },

  onShow() {
    this.loadData();
  },

  orderId: 0,

  async loadData() {
    try {
      const [order, progress]: any[] = await Promise.all([
        api.getOrder(this.orderId),
        api.getOrderProgress(this.orderId).catch(() => []),
      ]);
      // WXML 里不能调用页面方法，展示文案在这里提前算好
      const o: any = order;
      o._statusText = ORDER_STATUS[o.status] || '';
      o._freightText = formatMoney(o.freightAmount);
      o._discountText = formatMoney(o.discountAmount);
      o._finalText = formatMoney(o.finalAmount);
      o._hasPendingRefund = (o.refunds || []).some((r: any) => r.status === 1);
      o.items = (o.items || []).map((it: any) => {
        // 把定制信息（夹心口味/悄悄话）算成展示文案
        const co = it.customOptions || {};
        const parts: string[] = [];
        if (co.fillings?.layer1) parts.push(`第一层夹心：${co.fillings.layer1}`);
        if (co.fillings?.layer2) parts.push(`第二层夹心：${co.fillings.layer2}`);
        if (co.message) parts.push(`悄悄话：${co.message}`);
        return { ...it, _customText: parts.join('\n'), _subtotalText: formatMoney(it.subtotal) };
      });
      const progressList = (progress || []).map((p: any) => ({
        ...p,
        _stageText: STAGE_LABEL[p.stage] || '',
        _relText: relativeTime(p.createdAt),
      }));
      this.setData({ order: o, progress: progressList });
    } catch {}
  },

  onPay() {
    api.payOrder(this.orderId).then((res: any) => {
      const p = res?.payParams;
      if (!p || !p.paySign) {
        wx.showToast({ title: '支付参数异常，请稍后再试', icon: 'none' });
        return;
      }
      wx.requestPayment({
        timeStamp: p.timeStamp,
        nonceStr: p.nonceStr,
        package: p.package,
        signType: p.signType || 'MD5',
        paySign: p.paySign,
        success: () => { wx.showToast({ title: '支付成功' }); this.loadData(); },
        fail: () => { wx.showToast({ title: '支付已取消', icon: 'none' }); },
      });
    });
  },

  onCancel() {
    wx.showModal({
      title: '取消订单',
      content: '确定要取消吗？',
      success: (res: any) => {
        if (res.confirm) {
          api.cancelOrder(this.orderId).then(() => this.loadData());
        }
      },
    });
  },

  onConfirm() {
    api.confirmReceipt(this.orderId).then(() => {
      wx.showToast({ title: '已确认收货' });
      this.loadData();
    });
  },

  onRefund() {
    wx.showModal({
      title: '申请退款',
      editable: true,
      placeholderText: '说说退款原因（选填）',
      success: (res: any) => {
        if (!res.confirm) return;
        api.applyRefund(this.orderId, { reason: (res.content || '').trim() || '未填写原因' }).then(() => {
          wx.showToast({ title: '申请已提交' });
          this.loadData();
        });
      },
    });
  },

  onRate(e: any) {
    this.setData({ rating: Number(e.currentTarget.dataset.value) });
  },

  onReviewInput(e: any) {
    this.setData({ reviewContent: e.detail.value });
  },

  async onSubmitReview() {
    if (this.data.submittingReview) return;
    this.setData({ submittingReview: true });
    try {
      await api.reviewOrder(this.orderId, {
        rating: this.data.rating,
        content: this.data.reviewContent || undefined,
      });
      wx.showToast({ title: '谢谢评价' });
      this.loadData();
    } catch {
      this.setData({ submittingReview: false });
    }
  },
});