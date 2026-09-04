import { api } from '../../services/api';
import { formatDate } from '../../utils/format';

const STATUS_TEXT: Record<number, string> = { 1: '可用', 2: '已使用', 3: '已过期', 4: '已作废' };

Page({
  data: {
    list: [] as any[],
    loading: true,
  },

  onShow() {
    this.load();
  },

  async load() {
    this.setData({ loading: true });
    try {
      const raw = (await api.getMyCoupons()) as any[];
      const yuan = (n: number) => (n / 100).toString();
      const list = (raw || []).map((c) => {
        const isFree = c.type === 4;
        const isDiscount = c.type === 5;
        return {
          ...c,
          discountYuan: isFree
            ? '免单'
            : isDiscount
              ? `${Math.round(Number(c.discountRate || 1) * 100)}折`
              : yuan(c.discountCents),
          cond: isFree
            ? '整单免单'
            : isDiscount
              ? '全场可用'
              : c.thresholdCents
                ? '满 ' + yuan(c.thresholdCents) + ' 可用'
                : '无门槛',
          statusText: STATUS_TEXT[c.status] || '',
          validText: '有效期至 ' + formatDate(new Date(c.validTo)),
        };
      });
      this.setData({ list, loading: false });
    } catch {
      this.setData({ loading: false });
    }
  },

  onGoShop() {
    wx.switchTab({ url: '/pages/shop/shop' });
  },
});
