import { api, isAuthError } from '../../services/api';
import { relativeTime } from '../../utils/format';
import { logWarn } from '../../utils/log';
import { invalidateUnreadBadge } from '../../utils/badge';
import { openLink } from '../../utils/marketing';

Page({
  data: {
    list: [] as any[],
    loading: true,
    page: 1,
    hasMore: true,
    loadingMore: false,
    loadError: false,
    needLogin: false,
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
        needLogin: false,
      });
    } catch (err: any) {
      // 未登录（后端认证类错误码）不是网络故障：给「去登录」，别显示“还没有消息”
      const needLogin = isAuthError(err && err.code);
      this.setData({ loading: false, loadingMore: false, loadError: !needLogin, needLogin });
    }
  },

  // 未登录时去登录：入口在「我的」tab（与订单列表一致）
  goLogin() {
    wx.navigateTo({ url: '/pages/profile/profile' });
  },

  // 触底翻页（更早的通知）
  onReachBottom() {
    if (this.data.hasMore && !this.data.loadingMore) this.load(false);
  },
  async onTapItem(e: any) {
    const item = e.currentTarget.dataset.item;
    if (!item.isRead) {
      api.readNotification(item.id).catch((e) => logWarn('notify', '标记已读失败', e));
      // 已读后让 tabBar 红点下次刷新时立刻重算（否则节流期内会留着旧数字）
      invalidateUnreadBadge();
    }
    if (item.type === 1 && item.relatedId) {
      wx.navigateTo({ url: `/pages/order/detail?id=${item.relatedId}` });
    } else if (item.link) {
      // 系统/召回提醒带跳转（如「你还有 1 杯免费没用」→ 点单页）
      openLink(item.link);
    }
  },

  async onReadAll() {
    await api.readAllNotifications().catch((e) => logWarn('notify', '全部标记已读失败', e));
    invalidateUnreadBadge();
    this.load();
  },
});
