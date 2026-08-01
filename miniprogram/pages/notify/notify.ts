import { api } from '../../services/api';
import { relativeTime } from '../../utils/format';

Page({
  data: {
    list: [] as any[],
    loading: true,
  },

  onShow() {
    this.load();
  },

  async load() {
    try {
      const data: any = await api.listNotifications();
      const list = (data?.list || []).map((n: any) => ({ ...n, timeLabel: relativeTime(n.createdAt) }));
      this.setData({ list, loading: false });
    } catch {
      this.setData({ loading: false });
    }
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
