import { formatMoneySmart } from '../../utils/format';
import { api } from '../../services/api';
import { getCart, saveCart, cartTotal, CartMode, startCheckout } from '../../utils/cart';
import { logWarn } from '../../utils/log';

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
    priceYuan: formatMoneySmart(cents), // 统一金额口径：¥12.5 显示 12.5
    priceCents: cents,
    hasSpec: new Set(prices).size > 1,
    image: p.cover || (Array.isArray(p.mainImages) && p.mainImages[0]) || (Array.isArray(p.images) && p.images[0]) || '',
    isPreorder: p.preorder === 1 ? 1 : 0,
    drink: p.drink === 1 ? 1 : 0,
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
    mode: 'pickup' as string,
    // 购物车
    cartItems: [] as any[],
    cartCount: 0,
    cartTotalText: '0',
    showCartPanel: false,
    // 接口失败标记：不区分「加载失败」与「店里没上新」，会把网络故障说成没货
    loadError: false,
  },

  onLoad(options: any) {
    this.shopId = Number(options.id || 1);
    this.mode = options.mode || 'pickup';
    const titles: any = { dine: '堂食', pickup: '打包', delivery: '外卖' };
    this.setData({ pageTitle: titles[this.mode] || '菜单', mode: this.mode });
    this.loadData();
  },

  onShow() {
    this.refreshCart();
  },

  shopId: 1,
  mode: 'pickup' as string,

  // —— 购物车 ——
  refreshCart() {
    const mode = (this.mode || this.data.mode || 'pickup') as CartMode;
    this.mode = mode;
    const items = getCart(this.shopId, mode);
    const total = cartTotal(items);
    this.setData({
      cartItems: items,
      cartCount: (items || []).reduce((s, it) => s + (it.qty || 0), 0),
      cartTotalText: formatMoneySmart(total),
    });
  },

  goCartCheckout() {
    if (!wx.getStorageSync('token')) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      setTimeout(() => wx.switchTab({ url: '/pages/profile/profile' }), 400);
      return;
    }
    const mode = (this.mode || this.data.mode || 'pickup') as CartMode;
    this.mode = mode;
    if (!startCheckout(this.shopId, mode)) {
      wx.showToast({ title: '购物车是空的', icon: 'none' });
      return;
    }
    this.setData({ showCartPanel: false });
    wx.navigateTo({ url: `/pages/order/preview?shopId=${this.shopId}` });
  },

  toggleCartPanel() {
    this.setData({ showCartPanel: !this.data.showCartPanel });
  },

  // 购物车明细：改数量(+/-/删)
  onCartQty(e: any) {
    const id = String(e.currentTarget.dataset.id || '');
    const items = getCart(this.shopId, this.mode as CartMode).slice();
    const idx = items.findIndex((it) => it.lineId === id);
    if (idx < 0) return;
    const del = e.currentTarget.dataset.del;
    if (del) items.splice(idx, 1);
    else {
      const q = (items[idx].qty || 1) + Number(e.currentTarget.dataset.delta);
      if (q <= 0) items.splice(idx, 1);
      else items[idx] = { ...items[idx], qty: q };
    }
    saveCart(this.shopId, this.mode as CartMode, items);
    this.refreshCart();
  },

  // 点商品、点 + 都进详情：规格/糖冰/时段只在详情页选，避免两套入口各下各的单
  onAdd(e: any) {
    this.onTapProduct(e);
  },
  onTapProduct(e: any) {
    wx.navigateTo({ url: this.productUrl(e.currentTarget.dataset.id) });
  },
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
        loadError: false,
      });
      this.applyFilter();
    } catch (e) {
      logWarn('menu', '菜单加载失败', e);
      this.setData({ loadError: true, catTree: [], allProducts: [], products: [], itemCountText: '' });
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
});
