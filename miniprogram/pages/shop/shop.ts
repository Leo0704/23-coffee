import { api } from '../../services/api';

// 三个横排分类（照 demo ③：蛋糕 / 小甜点 / 伴手礼）
const CATS = [
  { key: 'shaped', label: '蛋糕', sub: 'CAKE' },
  { key: 'taste', label: '小甜点', sub: 'DESSERT' },
  { key: 'drink', label: '伴手礼', sub: 'GIFT' },
];

function detectCategory(subtitle: string | undefined): string {
  if (!subtitle) return 'other';
  if (subtitle.startsWith('🎂')) return 'shaped';
  if (subtitle.startsWith('🍰')) return 'taste';
  if (subtitle.startsWith('🥤')) return 'drink';
  return 'other';
}

function toCard(p: any) {
  return {
    id: p.id,
    name: p.title,
    sub: (p.subtitle || '').replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, ''),
    tags: Array.isArray(p.tags) ? p.tags.slice(0, 2) : [],
    priceYuan: p.priceCents ? (p.priceCents / 100).toFixed(0) : '',
    image: p.cover || (Array.isArray(p.images) ? p.images[0] : ''),
    _cat: detectCategory(p.subtitle),
  };
}

Page({
  data: {
    shop: null as any,
    allProducts: [] as any[],
    products: [] as any[],
    review: null as any,
    cats: CATS,
    activeCategory: 'shaped',
    activeCategoryLabel: '蛋糕',
    itemCountText: '0 items',
    q: '',
  },

  onLoad(options: any) {
    this.shopId = Number(options.id || 1);
    this.loadData();
  },

  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 2 });
    if (this.data.shop) this.loadProducts();
  },

  shopId: 1,

  async loadData() {
    wx.showLoading({ title: '正在为你准备' });
    try {
      const [shop, products, reviews]: any[] = await Promise.all([
        api.getShop(this.shopId),
        api.getShopProducts(this.shopId),
        api.getShopReviews(this.shopId),
      ]);
      const list = reviews?.list || [];
      this.setData({ shop, review: list[0] || null });
      this.applyFilter((products || []).map(toCard));
    } finally {
      wx.hideLoading();
    }
  },

  async loadProducts() {
    const { q } = this.data;
    let products: any[];
    if (q) {
      products = ((await api.searchProducts(q || undefined, undefined, this.shopId)) as any[]) || [];
    } else {
      products = ((await api.getShopProducts(this.shopId)) as any[]) || [];
    }
    this.applyFilter(products.map(toCard));
  },

  applyFilter(cards: any[]) {
    const { activeCategory } = this.data;
    const filtered = cards.filter((c: any) => c._cat === activeCategory);
    this.setData({
      allProducts: cards,
      products: filtered,
      itemCountText: `${filtered.length} items`,
    });
  },

  onSearchInput(e: any) {
    this.setData({ q: e.detail.value });
  },

  onSearchConfirm() {
    this.loadProducts();
  },

  onSwitchCategory(e: any) {
    const key = e.currentTarget.dataset.id;
    const cat = CATS.find((c) => c.key === key);
    if (!cat) return;
    this.setData({ activeCategory: key, activeCategoryLabel: cat.label });
    this.applyFilter(this.data.allProducts);
  },

  onTapProduct(e: any) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/product/product?id=${id}&shopId=${this.shopId}` });
  },

  onAdd(e: any) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/product/product?id=${id}&shopId=${this.shopId}` });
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
