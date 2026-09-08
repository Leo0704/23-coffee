import { api } from '../../services/api';
import { ORDER_STATUS, formatMoney, relativeTime } from '../../utils/format';

Page({
  data: {
    orders: [] as any[],
    loadError: false,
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
        // 消费方式：后端给 serveType（1堂食2打包3外卖）；旧单按配送/自提推
        _serveText: o.serveType == null
          ? (o.deliveryType === 2 ? '外卖' : '打包')
          : (Number(o.serveType) === 1 ? '堂食' : Number(o.serveType) === 3 ? '外卖' : '打包'),
        _relText: relativeTime(o.createdAt),
        _finalText: formatMoney(o.finalAmount),
        _isGroup: !!o._isGroup,
        _groupTitle: o._isGroup ? `组合单 · ${o._subCount || 2} 件分开交付` : '',
        _groupTimes: (o._subs || []).map((s: any) => `${s._date} ${s._time || ''}`.trim()).join('  /  '),
        _footText: o._isGroup ? `共 ${o._subCount || 2} 张子单` : `共 ${(o.items || []).length} 件`,
        items: (o.items || []).map((it: any) => ({ ...it, _subtotalText: formatMoney(it.subtotal) })),
      }));
      this.setData({ orders, loadError: false });
    } catch {
      this.setData({ loadError: true });
    }
  },

  onSwitchTab(e: any) {
    const id = e.currentTarget.dataset.id;
    this.setData({ activeStatus: id });
    this.loadOrders();
  },

  onTapOrder(e: any) {
    const id = Number(e.currentTarget.dataset.id);
    if (id < 0) {
      // 组合单（负 id = -groupId）：进组合详情
      wx.navigateTo({ url: `/pages/order/group?id=${-id}` });
      return;
    }
    wx.navigateTo({ url: '/pages/order/detail?id=' + id });
  },

  onGoShop() {
    // 回到点单首页，让顾客自己选 堂食/打包/外卖（而不是默认跳打包菜单）
    wx.switchTab({ url: '/pages/shop/shop' });
  },
});