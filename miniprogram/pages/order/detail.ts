import { api } from '../../services/api';
import { askSubscribe } from '../../utils/subscribe';
import { ORDER_STATUS, STAGE_LABEL, formatMoney, relativeTime } from '../../utils/format';

Page({
  data: {
    order: null as any,
    progress: [] as any[],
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
      // 取餐/送达时间文案（如“今天 14:00-15:00” / “9月8日 16:00”），后端已给 _pickupStart/_pickupEnd
      o._pickupText = (() => {
        if (!o.pickupDate) return '';
        const dt = new Date(String(o.pickupDate).slice(0, 10).replace(/-/g, '/'));
        const today = new Date();
        const dateKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        const dayLabel = String(o.pickupDate).slice(0, 10) === dateKey ? '今天' : `${dt.getMonth() + 1}月${dt.getDate()}日`;
        const s = o._pickupStart || '';
        const e = o._pickupEnd || '';
        return s ? `${dayLabel} ${s}${e && e !== s ? '-' + e : ''}` : dayLabel;
      })();
      o._hasPendingRefund = (o.refunds || []).some((r: any) => r.status === 1);
      o.items = (o.items || []).map((it: any) => {
        // 定制留言文案
        const co = it.customOptions || {};
        const parts: string[] = [];
        if (co.message) parts.push(`备注：${co.message}`);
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
    askSubscribe().then(() => api.payOrder(this.orderId)).then((res: any) => {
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
        askSubscribe().then(() => api.applyRefund(this.orderId, { reason: (res.content || '').trim() || '未填写原因' })).then(() => {
          wx.showToast({ title: '申请已提交' });
          this.loadData();
        });
      },
    });
  },
});