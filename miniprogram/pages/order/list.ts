import { api } from '../../services/api';
import { ORDER_STATUS, formatMoney, relativeTime } from '../../utils/format';

Page({
  data: {
    orders: [] as any[],
    activeStatus: '',
    tabs: [
      { id: '', label: '全部' },
      { id: '2,3', label: '待制作' },
      { id: '4,5,6,7', label: '待取餐' },
      { id: '8', label: '已完成' },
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