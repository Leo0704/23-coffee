import { api, isAuthError } from '../../services/api';
import { formatDate } from '../../utils/format';

const STATUS_TEXT: Record<number, string> = { 1: '可用', 2: '已使用', 3: '已过期', 4: '已作废' };

Page({
  data: {
    list: [] as any[],
    loading: true,
    loadError: false,
    needLogin: false,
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
      this.setData({ list, loading: false, loadError: false, needLogin: false });
    } catch (err: any) {
      // 未登录（后端认证类错误码）不是网络故障：给「去登录」，别报「加载失败」
      const needLogin = isAuthError(err && err.code);
      // 失败 ≠ 没有券：区分开，给重试入口，避免断网时误显示“还没有优惠券”
      this.setData({ loading: false, loadError: !needLogin, needLogin });
    }
  },

  // 未登录时去登录：入口在「我的」tab（与订单列表一致）
  goLogin() {
    wx.switchTab({ url: '/pages/profile/profile' });
  },

  onGoShop() {
    wx.switchTab({ url: '/pages/shop/shop' });
  },
});
