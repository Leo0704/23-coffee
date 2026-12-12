import { api, isAuthError } from '../../services/api';
import { ERR } from '../../utils/error-code';
import { askSubscribe, prefetchSubscribeTemplates } from '../../utils/subscribe';
import { orderStatusText, formatMoney } from '../../utils/format';
import { newIdemKey } from '../../utils/idempotency';
import { wxPay, pollAfterPay } from '../../utils/pay';
import { logWarn } from '../../utils/log';

Page({
  data: {
    order: null as any,
    gone: false,
    loadError: false,
    needLogin: false,
    memberLoaded: false,
    isMember: false,
    lotteryTickets: 0,
    memberThresholdCents: 10000,
    orderOffCents: 200,
  },

  onLoad(options: any) {
    this.orderId = Number(options.id);
    // 预取订阅模板 ID（askSubscribe 必须在点击的同步栈里调，见 utils/subscribe.ts）
    prefetchSubscribeTemplates();
    // 只赋值，数据加载统一走 onShow（onLoad 后必紧跟 onShow，避免双请求）
  },

  onShow() {
    this.loadData();
  },

  orderId: 0,
  // 支付后轮询句柄：onUnload 取消（页面销毁后不再回调 setData）
  _poll: null as any,

  onUnload() {
    this._poll?.cancel();
  },

  async loadData() {
    try {
      const order: any = await api.getOrder(this.orderId);
      // WXML 里不能调用页面方法，展示文案在这里提前算好
      const o: any = order;
      o._statusText = orderStatusText(o.status);
      o._discountText = formatMoney(o.discountAmount);
      // 组合单子单（groupId 非空）不能单独取消/支付，整组在 group 详情页操作
      o._pending = o.status === 1 && !o.groupId;
      o._groupId = o.groupId || 0;
      // 消费方式：后端已给 serveType（1堂食 2打包 3外卖）；没给(旧单)按配送/自提推
      o.serveType = o.serveType == null ? (o.deliveryType === 2 ? 3 : 2) : Number(o.serveType);
      o._serveText = o.serveType === 1 ? '堂食' : o.serveType === 3 ? '外卖配送' : '到店打包';
      o._freightText = formatMoney(o.freightAmount);
      o._finalText = formatMoney(o.finalAmount);
      o._paidAmount = o.paidAmount == null ? (o.finalAmount || 0) : o.paidAmount;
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
      o.items = (o.items || []).map((it: any) => {
        const co = it.customOptions || {};
        const parts: string[] = [];
        if (co.message) parts.push(`备注：${co.message}`);
        return { ...it, _customText: parts.join('\n'), _subtotalText: formatMoney(it.subtotal) };
      });
      this.setData({ order: o, gone: false, loadError: false, needLogin: false });
      this.loadMember();
    } catch (e: any) {
      const code = Number(e && (e.code != null ? e.code : e.data && e.data.code));
      // 31001=订单不存在（被删/被合并等）：白屏无益；未登录则引导去登录
      const gone = code === ERR.ORDER_NOT_FOUND;
      const needLogin = isAuthError(code);
      this.setData({ gone: gone && !this.data.order, needLogin, loadError: !gone && !needLogin });
    }
  },

  async loadMember() {
    try {
      const m: any = await api.getMember();
      this.setData({
        memberLoaded: true,
        isMember: !!m.isMember,
        lotteryTickets: m.lotteryTickets || 0,
        memberThresholdCents: m.memberThresholdCents || 10000,
        orderOffCents: m.orderOffCents || 200,
      });
    } catch (e) { logWarn('order', '会员抽奖信息加载失败（不影响订单展示）', e); }
  },

  onGoLottery() {
    wx.navigateTo({ url: '/pages/lottery/lottery' });
  },

  onGoMember() {
    wx.switchTab({ url: '/pages/member/member' });
  },

  // 兜底页返回：回到订单列表
  onBack() {
    wx.navigateBack({ fail: () => wx.redirectTo({ url: '/pages/order/list' }) });
  },

  // 未登录时去登录：入口在「我的」tab
  goLogin() {
    wx.navigateTo({ url: '/pages/profile/profile' });
  },

  onPay() {
    // busy 锁：防连点重复预支付；后端幂等 key 兑底
    if (this.data._paying) return;
    const idemKey = newIdemKey();
    this.setData({ _paying: true });
    askSubscribe()
      .then(() => api.payOrder(this.orderId, idemKey))
      .then((res: any) => {
        const started = wxPay(res?.payParams, {
          onSuccess: () => {
            wx.showToast({ title: '支付成功' });
            // 状态翻转靠微信异步回调：只 loadData 一次可能仍是「待付款/可再次支付」。
            // 与结果页同口径轮询到非待付为止（页面上此前没有这个轮询，顾客会看到困惑的报错）。
            this._poll = pollAfterPay(
              () => api.getOrder(this.orderId).then((o: any) => !!o && Number(o.status) !== 1),
              { onConfirmed: () => this.loadData(), onGiveUp: () => this.loadData() },
            );
          },
          onFail: (_err, cancelled) => {
            wx.showToast({ title: cancelled ? '支付已取消' : '支付失败，可在订单里继续付', icon: 'none' });
          },
        });
        if (!started) wx.showToast({ title: '支付未拉起，请在订单里继续付', icon: 'none' });
      })
      .catch((e: any) => logWarn('order', '支付预下单失败', e))
      .finally(() => this.setData({ _paying: false }));
  },

  onGoGroup() {
    const gid = Number(this.data.order?._groupId || 0);
    if (!gid) return;
    wx.navigateTo({ url: `/pages/order/group?id=${gid}` });
  },

  onCancel() {
    wx.showModal({
      title: '取消订单',
      content: '确定要取消吗？',
      success: (res: any) => {
        if (res.confirm) {
          api.cancelOrder(this.orderId, '', newIdemKey()).then(() => this.loadData());
        }
      },
    });
  },

});
