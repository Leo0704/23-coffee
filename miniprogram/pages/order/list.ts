import { api, isAuthError } from '../../services/api';
import { orderStatusText, formatMoney, relativeTime, formatDateTime } from '../../utils/format';
import { refreshUnreadBadge } from '../../utils/badge';
import { addToCart } from '../../utils/cart';

Page({
  data: {
    orders: [] as any[],
    loadError: false,
    needLogin: false,
    activeStatus: '',
    page: 1,
    hasMore: true,
    loadingMore: false,
    seenGroupIds: [] as number[],
    // 筛选严格按后端四态（1待付款/2已付款/8已完成/10已取消），不合并成 demo 的「进行中」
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
    refreshUnreadBadge(tb);
    this.loadOrders();
  },

  // 请求序号：切 tab / onShow 可能让多个列表请求同时在飞，若不丢弃旧响应，
  // 先发后到的那次会覆盖当前 tab 的数据（表现：tab 是「待付款」但列表是「全部」）。
  _reqSeq: 0 as number,

  async loadOrders(reset = true) {
    // 翻页仍要串行；但 reset（切 tab / onShow / 下拉刷新）不能被在飞的旧请求挡住
    if (!reset && this.data.loadingMore) return;
    // 序号要在「过了串行检查之后」才递增：否则被上面挡掉的那次调用会把这个号占掉，
    // 让正在飞的那个请求瞬间变成「过期」而被丢弃，而它又是唯一会清 loadingMore 的人
    // —— 结果是分页永久卡住。
    const seq = ++this._reqSeq;
    const page = reset ? 1 : this.data.page + 1;
    this.setData({ loadingMore: true });
    try {
      const data: any = await api.listOrders({
        status: this.data.activeStatus || undefined,
        page,
        pageSize: 20,
        excludeGroups: this.data.seenGroupIds || [],
      });
      if (seq !== this._reqSeq) return; // 已经有更新的请求发出 → 丢弃这次结果，不动 loadingMore（新请求会收尾）
      const map = (o: any) => {
        const serveText = o.serveType == null
          ? (o.deliveryType === 2 ? '外卖' : '打包')
          : (Number(o.serveType) === 1 ? '堂食' : Number(o.serveType) === 3 ? '外卖' : '打包');
        const datePart = (() => {
          const d = o.pickupDate ? String(o.pickupDate).slice(0, 10) : '';
          if (!d) return '';
          const nowD = new Date();
          const today = `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, '0')}-${String(nowD.getDate()).padStart(2, '0')}`;
          const tmwD = new Date(nowD.getTime() + 86400000);
          const tmw = `${tmwD.getFullYear()}-${String(tmwD.getMonth() + 1).padStart(2, '0')}-${String(tmwD.getDate()).padStart(2, '0')}`;
          if (d === today) return '今天';
          if (d === tmw) return '明天';
          const [, mo, dd] = d.split('-').map(Number);
          return `${mo}月${dd}日`;
        })();
        const timePart = o._pickupStart ? (o._pickupEnd ? `${o._pickupStart}–${o._pickupEnd}` : o._pickupStart) : '';
        const itemsText = o._isGroup
          ? `${o._subCount || 2} 件商品 · 分开交付`
          : (o.items || []).map((it: any) => `${it.productSnapshot?.name || ''} ×${it.qty || 1}`).join('、');
        return {
          ...o,
          _statusText: orderStatusText(o.status),
          _serveText: serveText,
          _relText: relativeTime(o.createdAt),
          _createdText: formatDateTime(o.createdAt),
          _finalText: formatMoney(o.finalAmount),
          _isGroup: !!o._isGroup,
          _isActive: Number(o.status) === 1 || Number(o.status) === 2,
          _noTail: String(o.orderNo || '').slice(-6),
          _codeLabel: Number(o.deliveryType) === 2 ? '外卖配送 · 注意查收' : Number(o.serveType) === 1 ? '堂食做好凭此码取餐' : '自取取餐码',
          _whenText: [datePart, timePart, serveText].filter(Boolean).join(' ') + (datePart && serveText ? '' : ''),
          _itemsText: itemsText,
          _groupTitle: o._isGroup ? '组合单 · ' + (o._subCount || 2) + ' 件分开交付' : '',
          _groupTimes: (o._subs || []).map((s2: any) => ((s2._date || '') + ' ' + (s2._time || '')).trim()).join('  /  '),
          _footText: o._isGroup ? '共 ' + (o._subCount || 2) + ' 张子单' : '共 ' + (o.items || []).reduce((a: number, it: any) => a + (Number(it.qty) || 1), 0) + ' 件',
          items: (o.items || []).map((it: any) => ({ ...it, _subtotalText: formatMoney(it.subtotal) })),
        };
      };
      const fresh = (data.list || []).map(map);
      const seenGroupIds = (this.data.seenGroupIds || []).concat(
        fresh.filter((x: any) => x._isGroup && x._groupId).map((x: any) => x._groupId),
      );
      this.setData({
        orders: reset ? fresh : (this.data.orders || []).concat(fresh),
        page,
        hasMore: !!(data.hasMore),
        seenGroupIds,
        loadError: false,
        loadingMore: false,
      });
    } catch (err: any) {
      if (seq !== this._reqSeq) return; // 旧请求的失败不要污染当前 tab
      // 未登录（后端认证类错误码）不该报「网络错误」，引导用户去登录
      const needLogin = isAuthError(err && err.code);
      this.setData({ loadError: !needLogin, needLogin, loadingMore: false });
    }
  },

  // 触底翻页（加载更早的历史订单）
  onReachBottom() {
    if (this.data.hasMore && !this.data.loadingMore) this.loadOrders(false);
  },

  // 下拉刷新：复用同一套请求序号，且不阻塞在飞的旧请求
  onPullDownRefresh() {
    this.loadOrders(true).finally(() => wx.stopPullDownRefresh());
  },

  // 分页失败后点重试：只重试“下一页”，不清掉已经看到的订单
  onRetryMore() {
    this.loadOrders(false);
  },
  onSwitchTab(e: any) {
    const id = e.currentTarget.dataset.id;
    this.setData({ activeStatus: id, seenGroupIds: [] });
    this.loadOrders(true);
  },

  // 去登录：登录入口在「我的」tab
  goLogin() {
    wx.navigateTo({ url: '/pages/profile/profile' });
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
    // 回到点单页（模式在页头自己切）
    wx.switchTab({ url: '/pages/menu/menu' });
  },

  onContact() {
    api.getShop(1).then((shop: any) => {
      if (shop?.contactPhone) wx.makePhoneCall({ phoneNumber: shop.contactPhone });
      else wx.showToast({ title: '店主还没留电话', icon: 'none' });
    }).catch(() => wx.showToast({ title: '店主还没留电话', icon: 'none' }));
  },

  // 再来一单：按原单规格（杯型/温度/糖度豆子备注）逐件加进对应模式的购物车；原取餐日已过则不带日期（今天取）
  buildReorderItems(ord: any) {
    const nowD = new Date();
    const todayLocal = `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, '0')}-${String(nowD.getDate()).padStart(2, '0')}`;
    const ordDate = ord.pickupDate ? String(ord.pickupDate).slice(0, 10) : '';
    const keepDate = ordDate && ordDate >= todayLocal ? ordDate : undefined;
    return (ord.items || []).filter((it: any) => it.productId).map((it: any) => ({
      productId: it.productId,
      name: it.productSnapshot?.name || '',
      catName: '',
      specName: it.specName || '',
      qty: it.qty || 1,
      unitPrice: it.unitPrice, price: it.unitPrice, subtotal: it.subtotal,
      customOptions: it.customOptions || {},
      temp: it.temp || 0, bean: it.bean || 0, beanName: it.beanName || '',
      freeCupEligible: 0, // 历史单不存该标记；想要免杯进商品详情重选
      ...(keepDate ? { pickupDate: keepDate, pickupTimeStart: ord._pickupStart || undefined, pickupTimeEnd: ord._pickupEnd || undefined } : {}),
    }));
  },

  async onReorder(e: any) {
    const id = Number(e.currentTarget.dataset.id);
    try {
      let ordersToAdd: any[] = [];
      let mode: string = 'pickup';
      let shopId = 1;
      if (id < 0) {
        const g: any = await api.getOrderGroup(-id);
        ordersToAdd = g?.orders || [];
        const first = ordersToAdd[0];
        if (first) { mode = Number(first.serveType) === 1 ? 'dine' : Number(first.serveType) === 3 ? 'delivery' : 'pickup'; shopId = Number(first.shopId) || 1; }
      } else {
        const ord = (this.data.orders || []).find((x: any) => x.id === id);
        ordersToAdd = ord ? [ord] : [];
        if (ord) { mode = Number(ord.serveType) === 1 ? 'dine' : Number(ord.serveType) === 3 ? 'delivery' : 'pickup'; shopId = Number(ord.shopId) || 1; }
      }
      let added = 0;
      for (const ord of ordersToAdd) {
        for (const ci of this.buildReorderItems(ord)) { addToCart(shopId, mode as any, ci); added += 1; }
      }
      if (!added) throw new Error('empty');
      wx.setStorageSync('menu:pendingMode', mode);
      wx.switchTab({ url: '/pages/menu/menu' });
      wx.showToast({ title: '已按上次的加入购物车，可再调整数量', icon: 'none' });
    } catch {
      wx.showToast({ title: '再来一单失败，请从菜单重新点', icon: 'none' });
    }
  },
});