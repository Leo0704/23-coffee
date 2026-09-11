import { api, isAuthError } from '../../services/api';
import { logWarn } from '../../utils/log';

const TYPE_TEXT: Record<number, string> = {
  1: '注册礼',
  2: '消费获得',
  3: '兑换消耗',
  4: '退款回滚',
  5: '过期',
  6: '抽奖消耗',
  7: '抽奖中奖',
};

Page({
  data: {
    member: null as any,
    list: [] as any[],
    loading: true,
    loadError: false,
    needLogin: false,
    page: 1,
    hasMore: true,
    loadingMore: false,
  },

  onShow() {
    this.load();
  },

  async load(reset = true) {
    if (this.data.loadingMore) return;
    const page = reset ? 1 : this.data.page + 1;
    if (reset) this.setData({ loading: true }); else this.setData({ loadingMore: true });
    try {
      const logs = await api.getPointLogs(page);
      const list = (logs.list || []).map((x: any) => ({
        ...x,
        typeText: TYPE_TEXT[x.type] || '积分变动',
        amountText: (x.amount > 0 ? '+' : '') + x.amount,
        timeText: (x.createdAt || '').replace('T', ' ').slice(0, 16),
      }));
      const prev = reset ? [] : (this.data.list || []);
      this.setData({
        list: prev.concat(list.filter((x: any) => !prev.some((y: any) => y.id === x.id))),
        page,
        hasMore: !!(logs.hasMore),
        loading: false,
        loadingMore: false,
        loadError: false,
        needLogin: false,
      });
    } catch (err: any) {
      // 未登录（后端认证类错误码）不是网络故障：给「去登录」，别报「加载失败」
      const needLogin = isAuthError(err && err.code);
      this.setData({ loading: false, loadingMore: false, loadError: !needLogin, needLogin });
    }
    if (reset) {
      try { const member = await api.getMember(); this.setData({ member }); } catch (e) { logWarn('points', '会员信息加载失败（不影响积分列表）', e); }
    }
  },

  // 未登录时去登录：入口在「我的」tab（与订单列表一致）
  goLogin() {
    wx.switchTab({ url: '/pages/profile/profile' });
  },

  // 触底翻页（更早的积分明细）
  onReachBottom() {
    if (this.data.hasMore && !this.data.loadingMore) this.load(false);
  },
  onGoShop() {
    wx.switchTab({ url: '/pages/shop/shop' });
  },

  // 去积分商城
  onRedeem() {
    wx.navigateTo({ url: '/pages/redeem/redeem' });
  },
});
