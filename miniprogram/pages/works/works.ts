import { api } from '../../services/api';
import { formatDate } from '../../utils/format';

const CATEGORY_META: Record<string, { label: string; emoji: string }> = {
  shaped: { label: '造型蛋糕', emoji: '🎂' },
  taste: { label: '口味蛋糕', emoji: '🍰' },
  drink: { label: '应季饮品', emoji: '🥤' },
  other: { label: '作品', emoji: '✨' },
};

function getCategoryMeta(subtitle: string | undefined) {
  if (!subtitle) return CATEGORY_META.other;
  if (subtitle.startsWith('🎂')) return CATEGORY_META.shaped;
  if (subtitle.startsWith('🍰')) return CATEGORY_META.taste;
  if (subtitle.startsWith('🥤')) return CATEGORY_META.drink;
  return CATEGORY_META.other;
}

Page({
  data: {
    entries: [] as any[],
    totalCount: 0,
    loading: true,
  },

  onLoad() {
    this.loadWorks();
  },

  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 1 });
  },

  onPullDownRefresh() {
    this.loadWorks().then(() => wx.stopPullDownRefresh());
  },

  async loadWorks() {
    this.setData({ loading: true });
    try {
      const raw: any[] = (await api.getShopWorks(1)) || [];

      // 按 workDate 倒序（最新在前），无日期排最后
      const sorted = [...raw].sort((a: any, b: any) => {
        const da = a.workDate ? new Date(a.workDate).getTime() : 0;
        const db = b.workDate ? new Date(b.workDate).getTime() : 0;
        return db - da;
      });

      const entries = sorted.map((w: any, i: number) => {
        const images: string[] = Array.isArray(w.images) ? w.images : w.cover ? [w.cover] : [];
        const meta = getCategoryMeta(w.subtitle);
        return {
          id: w.id,
          title: w.title,
          subtitle: w.subtitle,
          categoryLabel: meta.label,
          categoryEmoji: meta.emoji,
          images,
          angleCount: images.length,
          // 完整故事（不再截断）
          story: w.story || '',
          tags: w.tags || [],
          dateLabel: w.workDate ? formatDate(w.workDate) : '',
          yearMonth: w.workDate ? formatDate(w.workDate).slice(0, 7) : '',
          priceYuan: w.priceCents ? (w.priceCents / 100).toFixed(0) : '',
          statusTag: w.productId ? '可同款定制' : '仅展示',
          isCustomizable: !!w.productId,
          isHot: i < 3,
        };
      });

      this.setData({ entries, totalCount: raw.length, loading: false });
    } catch {
      this.setData({ loading: false });
    }
  },

  onTapWork(e: any) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/works/detail?id=${id}` });
  },
});
