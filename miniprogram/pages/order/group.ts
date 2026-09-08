import { api } from '../../services/api';
import { orderStatusText, formatMoney } from '../../utils/format';

Page({
  data: {
    groupId: 0,
    group: null as any,
    subs: [] as any[],
    balance: 0,
    balanceText: '',
    canPayByBalance: false,
    busyPay: '', // '' | 'wx' | 'balance'，防连点
  },

  onLoad(options: any) {
    this.setData({ groupId: Number(options.id) });
    this.loadData();
  },
  onShow() {
    if (this.data.groupId) this.loadData();
  },

  async loadData() {
    try {
      const g: any = await api.getOrderGroup(this.data.groupId);
      g._finalText = formatMoney(g.finalAmount || 0);
      const subs = (g.orders || []).map((o: any) => {
        const oo = o as any;
        oo._statusText = orderStatusText(oo.status, oo.refundSettled);
        oo._finalText = formatMoney(oo.finalAmount);
        oo._serveText = Number(oo.serveType) === 1 ? '堂食' : Number(oo.serveType) === 3 ? '外卖' : '打包';
        // 交付时间文案
        let pick = '';
        const d = String(oo.pickupDate || '').slice(0, 10);
        if (d) {
          const dt = new Date(d.replace(/-/g, '/'));
          const today = new Date();
          const dayLabel = d === `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}` ? '今天' : `${dt.getMonth() + 1}月${dt.getDate()}日`;
          pick = `${dayLabel}${oo._pickupStart ? ' ' + oo._pickupStart + (oo._pickupEnd && oo._pickupEnd !== oo._pickupStart ? '-' + oo._pickupEnd : '') : ''}`;
        }
        oo._pickText = pick || (Number(oo.serveType) === 3 ? '外卖配送' : '到店取');
        // 商品摘要
        const qty = (oo.items || []).reduce((s: number, it: any) => s + (it.qty || 0), 0);
        const first = oo.items?.[0]?.productSnapshot?.name || '';
        oo._goodsText = qty > 1 ? (first ? `${first} 等 ${qty} 件` : `${qty} 件`) : first || '';
        return oo;
      });
      this.setData({
        group: g,
        subs,
        canPayByBalance: Number(g.status) === 1 && this.data.balance >= (Number(g.finalAmount) || 0),
      });
    } catch {}
    // 拉余额用于判断是否可余额支付（不影响主体展示）
    api.getMember().then((m: any) => {
      const balance = (m && m.balance) || 0;
      this.setData({
        balance,
        balanceText: formatMoney(balance),
        canPayByBalance:
          this.data.group && Number(this.data.group.status) === 1 && balance >= (Number(this.data.group.finalAmount) || 0),
      });
    }).catch(() => {});
  },

  // —— 整组继续支付 / 取消（H5：支付失败/取消后的出口）——
  onPayWx() {
    if (this.data.busyPay) return;
    this.setData({ busyPay: 'wx' });
    api.payOrderGroup(this.data.groupId)
      .then((r: any) => {
        const p = r && r.payParams;
        if (!p || !p.package) {
          wx.showToast({ title: '支付未拉起，请稍后重试', icon: 'none' });
          this.setData({ busyPay: '' });
          return;
        }
        wx.requestPayment({
          timeStamp: p.timeStamp,
          nonceStr: p.nonceStr,
          package: p.package,
          signType: p.signType || 'MD5',
          paySign: p.paySign,
          success: () => {
            wx.showToast({ title: '支付成功', icon: 'success' });
            this.loadData();
          },
          fail: () => {
            wx.showToast({ title: '支付未完成，可稍后重试', icon: 'none' });
          },
          complete: () => this.setData({ busyPay: '' }),
        });
      })
      .catch((e: any) => {
        wx.showToast({ title: (e && e.message) || '支付拉起失败，请重试', icon: 'none' });
        this.setData({ busyPay: '' });
      });
  },

  onPayBalance() {
    if (this.data.busyPay) return;
    this.setData({ busyPay: 'balance' });
    api.payOrderGroupWithBalance(this.data.groupId)
      .then(() => {
        wx.showToast({ title: '余额支付成功', icon: 'success' });
        this.loadData();
      })
      .catch((e: any) => {
        wx.showToast({ title: (e && e.message) || '余额支付失败', icon: 'none' });
        // 余额不足等：允许转微信支付（按钮仍在）
        this.setData({ busyPay: '' });
      });
  },

  onCancelGroup() {
    if (this.data.busyPay) return;
    wx.showModal({
      title: '取消组合单',
      content: '本组合单尚未付款，取消后库存与优惠券即时释放；已付款的组合单如需退款请联系店主。确认取消吗？',
      success: (r: any) => {
        if (!r.confirm) return;
        this.setData({ busyPay: 'cancel' });
        api.cancelOrderGroup(this.data.groupId, 'user-cancel')
          .then(() => {
            wx.showToast({ title: '已取消', icon: 'success' });
            setTimeout(() => wx.navigateBack(), 600);
          })
          .catch((e: any) => {
            wx.showToast({ title: (e && e.message) || '取消失败', icon: 'none' });
            this.setData({ busyPay: '' });
          });
      },
    });
  },

  onTapSub(e: any) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/order/detail?id=${id}` });
  },
});
