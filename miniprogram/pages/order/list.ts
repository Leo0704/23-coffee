import { api } from '../../services/api';
import { ORDER_STATUS, formatMoney, relativeTime } from '../../utils/format';

Page({
  data: {
    orders: [] as any[],
    activeStatus: '',
    tabs: [
      { id: '', label: '全部' },
      { id: '1', label: '待付款' },
      { id: '2', label: '已付款' },
      { id: '8', label: '已完成' },
      { id: '10', label: '已取消' },
    ],
  },

  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 2 });
    this.loadOrders();
  },

  async loadOrders() {
    try {
      const data: any = await api.listOrders(this.data.activeStatus || undefined);
      // WXML 里不能调用页面方法，展示文案在这里提前算好
      const orders = (data.list || []).map((o: any) => ({
        ...o,
        _statusText: ORDER_STATUS[o.status] || '',
        _relText: relativeTime(o.createdAt),
        _finalText: formatMoney(o.finalAmount),
        items: (o.items || []).map((it: any) => ({ ...it, _subtotalText: formatMoney(it.subtotal) })),
      }));
      this.setData({ orders });
    } catch {}
  },

  onSwitchTab(e: any) {
    const id = e.currentTarget.dataset.id;
    this.setData({ activeStatus: id });
    this.loadOrders();
  },

  onTapOrder(e: any) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/order/detail?id=' + id });
  },

  onGoShop() {
    wx.navigateTo({ url: '/pages/menu/menu' });
  },
});