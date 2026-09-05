import { api } from '../../services/api';

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function specPrices(p: any): number[] {
  const raw = p.specConfig;
  const arr = Array.isArray(raw) ? raw : [];
  return arr.map((s: any) => Number(s?.price)).filter((n: number) => n > 0);
}
function toCard(p: any, weekdayById: Map<number, number | null>, todayIdx: number) {
  const rel = p.categoryRel || {};
  const isDirect = !rel.parentId;
  const prices = specPrices(p);
  const cents = prices.length ? Math.min(...prices) : (p.basePrice ?? p.priceCents ?? 0);
  const wd = isDirect ? null : (weekdayById.get(rel.id) ?? null);
  return {
    id: p.id,
    name: p.name || p.title || '',
    priceYuan: (cents / 100).toFixed(0),
    priceCents: cents,
    hasSpec: new Set(prices).size > 1,
    image: p.cover || (Array.isArray(p.mainImages) && p.mainImages[0]) || (Array.isArray(p.images) && p.images[0]) || '',
    _cat: isDirect ? rel.id : rel.parentId,
    _catName: isDirect ? rel.name : (rel.parent?.name || rel.parentName || ''),
    _sub: isDirect ? 0 : rel.id,
    _subName: isDirect ? '' : (rel.name || ''),
    _direct: isDirect,
    _weekday: wd,
    offDay: wd != null && wd !== todayIdx,
    weekdayHint: wd == null ? '' : (wd === todayIdx ? '今日在卖' : `${WEEKDAY_NAMES[wd]}可买`),
  };
}

Page({
  data: {
    shop: null as any,
    allProducts: [] as any[],
    products: [] as any[],
    activeCategory: 0,
    activeSub: 0, // 0=尚未选小分类；点大分类时落到第一个可卖的小标签
    pageTitle: '菜单' as string,
    catTree: [] as any[],
    itemCountText: '',
    todayWeekday: '',
    todayIdx: 0,
  },

  onLoad(options: any) {
    this.shopId = Number(options.id || 1);
    this.mode = options.mode || 'pickup';
    const titles: any = { dine: '堂食', pickup: '打包', delivery: '外卖' };
    this.setData({ pageTitle: titles[this.mode] || '菜单' });
    this.loadData();
  },

  onShow() {},

  shopId: 1,
  mode: 'pickup' as string,

  async loadData() {
    wx.showLoading({ title: '正在为你准备' });
    try {
      const [shop, products, catTree]: any[] = await Promise.all([
        api.getShop(this.shopId),
        api.getShopProducts(this.shopId),
        api.getCategories(),
      ]);
      const today = new Date();
      const todayWeekday = WEEKDAY_NAMES[today.getDay()];
      const todayIdx = today.getDay(); // 0=周日..6=周六
      const weekdayById = new Map<number, number | null>();
      const displayTree = (catTree || []).map((p: any) => {
        const subs: any[] = (p.children || []).map((c: any) => {
          weekdayById.set(c.id, c.weekday ?? null);
          return { key: c.id, label: c.name, weekday: c.weekday ?? null };
        });
        return { key: p.id, label: p.name, subs };
      });
      this.setData({
        shop,
        catTree: displayTree,
        todayWeekday,
        todayIdx,
        allProducts: (products || []).map((p: any) => toCard(p, weekdayById, todayIdx)),
      });
      this.applyFilter();
    } finally {
      wx.hideLoading();
    }
  },

  // 点大分类：落到第一个每天都卖的小标签；甜品这类按天卖的，落到今天那一档
  defaultSub(node: any): number {
    const subs = node?.subs || [];
    if (!subs.length) return 0;
    const open = subs.find((s: any) => s.weekday == null);
    if (open) return open.key;
    const todaySub = subs.find((s: any) => s.weekday === this.data.todayIdx);
    return todaySub ? todaySub.key : 0;
  },

  applyFilter() {
    const { catTree, allProducts, activeCategory, activeSub, todayIdx } = this.data;
    let curCat = activeCategory;
    let curSub = activeSub;
    if (!curCat && catTree.length) {
      curCat = catTree[0].key;
      if (!curSub) curSub = this.defaultSub(catTree[0]);
    }

    const node: any = catTree.find((c: any) => c.key === curCat);
    const onToday = (p: any) => p._weekday == null || p._weekday === todayIdx;

    let filtered: any[] = [];
    if (node && (node.subs || []).length) {
      filtered = curSub
        ? allProducts.filter((c: any) => c._cat === curCat && c._sub === curSub)
        : allProducts.filter((c: any) => c._cat === curCat && onToday(c));
    } else {
      filtered = allProducts.filter((c: any) => c._cat === curCat && !c._sub);
    }

    this.setData({
      products: filtered,
      itemCountText: filtered.length ? `${filtered.length} 款` : '',
      activeCategory: curCat,
      activeSub: curSub,
    });
  },

  onSwitchCategory(e: any) {
    const id = Number(e.currentTarget.dataset.id);
    const node = (this.data.catTree || []).find((c: any) => c.key === id);
    this.setData({ activeCategory: id, activeSub: this.defaultSub(node) });
    this.applyFilter();
  },

  onSwitchSub(e: any) {
    const cat = Number(e.currentTarget.dataset.cat);
    const sub = Number(e.currentTarget.dataset.id);
    this.setData({ activeCategory: cat, activeSub: sub });
    this.applyFilter();
  },

  productUrl(id: number) {
    return `/pages/product/product?id=${id}&shopId=${this.shopId}&mode=${this.mode}`;
  },

  onTapProduct(e: any) {
    wx.navigateTo({ url: this.productUrl(e.currentTarget.dataset.id) });
  },

  onAdd(e: any) {
    wx.navigateTo({ url: this.productUrl(e.currentTarget.dataset.id) });
  },
});
