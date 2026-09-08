import { api } from '../../services/api';
import { relativeTime } from '../../utils/format';

Page({
  data: {
    list: [] as any[],
    loading: true,
    page: 1,
    hasMore: true,
    loadingMore: false,
    loadError: false,
  },

  onShow() {
    this.load();
  },

  async load(reset = true) {
    if (this.data.loadingMore) return;
    const page = reset ? 1 : this.data.page + 1;
    if (reset) this.setData({ loading: true }); else this.setData({ loadingMore: true });
    try {
      const data: any = await api.listNotifications({ page });
      const fresh = (data?.list || []).map((n: any) => ({ ...n, timeLabel: relativeTime(n.createdAt) }));
      const prev = reset ? [] : (this.data.list || []);
      this.setData({
        list: prev.concat(fresh.filter((x: any) => !prev.some((y: any) => y.id === x.id))),
        page,
        hasMore: !!(data && data.hasMore),
        loading: false,
        loadingMore: false,
        loadError: false,
      });
    } catch {
      this.setData({ loading: false, loadingMore: false, loadError: true });
    }
  },

  // 触底翻页（更早的通知）
  onReachBottom() {
    if (this.data.hasMore && !this.data.loadingMore) this.load(false);
  },
  async onTapItem(e: any) {
    const item = e.currentTarget.dataset.item;
    if (!item.isRead) {
      api.readNotification(item.id).catch(() => {});
    }
    if (item.type === 1 && item.relatedId) {
      wx.navigateTo({ url: `/pages/order/detail?id=${item.relatedId}` });
    }
  },

  async onReadAll() {
    await api.readAllNotifications().catch(() => {});
    this.load();
  },
});
