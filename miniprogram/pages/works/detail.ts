import { api } from '../../services/api';
import { formatDate } from '../../utils/format';

function detectCategory(subtitle: string | undefined): string {
  if (!subtitle) return 'other';
  if (subtitle.startsWith('🎂')) return 'shaped';
  if (subtitle.startsWith('🍰')) return 'taste';
  if (subtitle.startsWith('🥤')) return 'drink';
  return 'other';
}

const CATEGORY_LABEL: Record<string, string> = {
  shaped: '造型蛋糕',
  taste: '口味蛋糕',
  drink: '应季饮品',
  other: '作品',
};

Page({
  data: {
    work: null as any,
    images: [] as string[],
    category: 'other',
    categoryLabel: '作品',
    current: 0,
    priceYuan: '',
    loading: true,
  },

  onLoad(options: any) {
    this.loadWork(Number(options.id));
  },

  onShareAppMessage() {
    const w = this.data.work;
    return {
      title: w ? `${w.title} · ${w.subtitle || ''}` : 'okay cake 作品',
      path: `/pages/works/detail?id=${w?.id || ''}`,
    };
  },

  async loadWork(id: number) {
    this.setData({ loading: true });
    try {
      const work: any = await api.getWork(id);
      const images: string[] =
        Array.isArray(work.images) && work.images.length > 0
          ? work.images
          : work.cover
          ? [work.cover]
          : [];
      const category = detectCategory(work.subtitle);
      work.dateLabel = work.workDate
        ? formatDate(work.workDate).slice(0, 7).replace('-', ' · ')
        : '手作 · 日常';
      work.priceYuan = work.priceCents ? (work.priceCents / 100).toFixed(0) : '';
      this.setData({
        work,
        images,
        category,
        categoryLabel: CATEGORY_LABEL[category] || '作品',
        priceYuan: work.priceYuan,
        loading: false,
      });
      if (work.title) wx.setNavigationBarTitle({ title: work.title });
    } catch {
      this.setData({ loading: false });
    }
  },

  onSwiperChange(e: any) {
    this.setData({ current: e.detail.current });
  },

  onPreviewImage(e: any) {
    const idx = e.currentTarget.dataset.idx;
    wx.previewImage({ current: this.data.images[idx], urls: this.data.images });
  },

  onTapTag(e: any) {
    const tag = e.currentTarget.dataset.tag;
    wx.showToast({ title: `#${tag}`, icon: 'none' });
  },

  onCustomize() {
    // 有关联商品 → 跳商品定制；没有 → 跳店铺
    const w = this.data.work;
    if (w?.productId) {
      wx.navigateTo({ url: `/pages/product/product?id=${w.productId}&shopId=${w.shopId || 1}` });
    } else {
      wx.switchTab({ url: '/pages/shop/shop' });
    }
  },

  onShareWork() {
    // 触发右上角分享
  },

  onContact() {
    wx.showToast({ title: '联系店主请到「我的」', icon: 'none' });
  },
});
