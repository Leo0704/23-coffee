import { api, isAuthError } from '../../services/api';
import { orderStatusText, formatMoney, relativeTime } from '../../utils/format';
import { refreshUnreadBadge } from '../../utils/badge';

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
      const map = (o: any) => ({
        ...o,
        _statusText: orderStatusText(o.status),
        _serveText: o.serveType == null
          ? (o.deliveryType === 2 ? '外卖' : '打包')
          : (Number(o.serveType) === 1 ? '堂食' : Number(o.serveType) === 3 ? '外卖' : '打包'),
        _relText: relativeTime(o.createdAt),
        _finalText: formatMoney(o.finalAmount),
        _isGroup: !!o._isGroup,
        _groupTitle: o._isGroup ? '组合单 · ' + (o._subCount || 2) + ' 件分开交付' : '',
        _groupTimes: (o._subs || []).map((s2: any) => ((s2._date || '') + ' ' + (s2._time || '')).trim()).join('  /  '),
        _footText: o._isGroup ? '共 ' + (o._subCount || 2) + ' 张子单' : '共 ' + (o.items || []).length + ' 件',
        items: (o.items || []).map((it: any) => ({ ...it, _subtotalText: formatMoney(it.subtotal) })),
      });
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
    wx.switchTab({ url: '/pages/profile/profile' });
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