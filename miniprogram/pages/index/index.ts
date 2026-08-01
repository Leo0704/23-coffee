import { api } from '../../services/api';
import { formatDate } from '../../utils/format';

Page({
  data: {
    shop: null as any,
    nextDays: [] as any[],
    sweets: [] as any[],
    loading: true,
  },

  onLoad() {
    this.loadData();
  },

  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 0 });
    this.loadData();
  },

  onPullDownRefresh() {
    this.loadData().then(() => wx.stopPullDownRefresh());
  },

  async loadData() {
    this.setData({ loading: true });
    try {
      const shop = await api.getShop(1);

      // 把数字字段在 ts 里算成展示用字符串，wxml 不支持 .toFixed()
      const fee = shop?.deliveryFeePerKm;
      const minAmt = shop?.minDeliveryAmount;
      const radius = shop?.deliveryRadiusKm;
      const minHours = shop?.minBookHours || 24;
      const rating = shop?.avgRating;

      shop._deliveryText = radius
        ? (fee ? (fee / 100).toFixed(2) : '面议') +
          ' 元/公里起' +
          (minAmt ? '，满 ' + (minAmt / 100).toFixed(0) + ' 元起送' : '')
        : '';
      shop._minHoursText = minHours + ' 小时';
      shop._ratingText = rating ? Number(rating).toFixed(1) : '—';
      shop._ordersText = (shop?.totalOrders || 0) + '';

      const today = new Date();
      const todayStr = formatDate(today);
      const tomorrowStr = formatDate(new Date(today.getTime() + 86400000));
      const month = todayStr.slice(0, 7);
      // 下个月（月底时本月剩不足 4 天，需要跨月补齐）
      const nextMonth = formatDate(new Date(today.getFullYear(), today.getMonth() + 1, 1)).slice(0, 7);
      let nextDays: any[] = [];
      try {
        const cap: any = await api.getShopCapacityMonth(1, month);
        let pool = (cap.days || []).filter((d: any) => d.date >= todayStr);
        // 本月剩余不足 4 天，再拉下个月接上
        if (pool.length < 4) {
          try {
            const capNext: any = await api.getShopCapacityMonth(1, nextMonth);
            pool = pool.concat(capNext.days || []);
          } catch {}
        }
        nextDays = pool
          .slice(0, 4)
          .map((d: any) => {
            let label = d.date.slice(5).replace('-', '月') + '日';
            if (d.date === todayStr) label = '今天';
            else if (d.date === tomorrowStr) label = '明天';
            return {
              ...d,
              dayLabel: label,
              full: d.status !== 'available',
              statusText: d.status === 'available' ? '还剩 ' + d.remaining : d.status === 'full' ? '已约满' : d.status === 'closed' ? '休息' : '',
            };
          });
      } catch {}

      let sweets: any[] = [];
      try {
        const prods: any[] = (await api.getShopProducts(1)) || [];
        sweets = prods.slice(0, 2).map((p: any) => ({
          id: p.id,
          name: p.title,
          sub: (p.subtitle || '').replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, ''),
          tags: Array.isArray(p.tags) ? p.tags.slice(0, 2) : [],
          priceYuan: p.priceCents ? (p.priceCents / 100).toFixed(0) : '',
          image: p.cover || (Array.isArray(p.images) ? p.images[0] : ''),
        }));
      } catch {}

      this.setData({ shop, nextDays, sweets, loading: false });
    } catch {
      this.setData({ loading: false });
    }
  },

  onGoShop() {
    wx.switchTab({ url: '/pages/shop/shop' });
  },

  onTapSweet(e: any) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/product/product?id=${id}&shopId=1` });
  },

  onGoWorks() {
    wx.switchTab({ url: '/pages/works/works' });
  },

  onLucky() {
    wx.navigateTo({ url: '/pages/lottery/lottery' });
  },

  onContact() {
    const phone = this.data.shop?.contactPhone;
    if (phone) {
      wx.makePhoneCall({ phoneNumber: phone });
    } else {
      wx.showToast({ title: '店主还没留电话', icon: 'none' });
    }
  },
});
