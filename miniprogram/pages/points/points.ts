import { api } from '../../services/api';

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
  },

  onShow() {
    this.load();
  },

  async load() {
    this.setData({ loading: true });
    try {
      const [member, logs]: any[] = await Promise.all([api.getMember(), api.getPointLogs(1)]);
      const list = (logs.list || []).map((x: any) => ({
        ...x,
        typeText: TYPE_TEXT[x.type] || '积分变动',
        amountText: (x.amount > 0 ? '+' : '') + x.amount,
        timeText: (x.createdAt || '').replace('T', ' ').slice(0, 16),
      }));
      this.setData({ member, list, loading: false, loadError: false });
    } catch {
      this.setData({ loading: false, loadError: true });
    }
  },

  onGoShop() {
    wx.switchTab({ url: '/pages/shop/shop' });
  },

  // 去积分商城
  onRedeem() {
    wx.navigateTo({ url: '/pages/redeem/redeem' });
  },
});
