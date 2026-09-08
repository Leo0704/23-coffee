import { api } from '../../services/api';
import { ORDER_STATUS, formatMoney } from '../../utils/format';

Page({
  data: {
    groupId: 0,
    group: null as any,
    subs: [] as any[],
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
        oo._statusText = ORDER_STATUS[oo.status] || '';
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
      this.setData({ group: g, subs });
    } catch {}
  },

  onTapSub(e: any) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/order/detail?id=${id}` });
  },
});
