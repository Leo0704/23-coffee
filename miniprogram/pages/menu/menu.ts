import { api } from '../../services/api';

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function toCard(p: any) {
  const rel = p.categoryRel || {};
  const isDirect = !rel.parentId; // 直挂在大分类下（如蛋糕）→ 无二级
  return {
    id: p.id,
    name: p.name || p.title || '',
    priceYuan: ((p.basePrice ?? p.priceCents ?? 0) / 100).toFixed(0),
    priceCents: p.basePrice ?? p.priceCents ?? 0,
    hasSpec: (p.specConfig || []).length > 0,
    image: p.cover || (Array.isArray(p.mainImages) && p.mainImages[0]) || (Array.isArray(p.images) && p.images[0]) || '',
    _cat: isDirect ? rel.id : rel.parentId,      // 大分类 id
    _catName: isDirect ? rel.name : (rel.parent?.name || rel.parentName || ''),  // 大分类名
    _sub: isDirect ? 0 : rel.id,                 // 二级小分类 id（无则 0）
    _subName: isDirect ? '' : (rel.name || ''),  // 二级小分类名
    _direct: isDirect,
  };
}

Page({
  data: {
    shop: null as any,
    allProducts: [] as any[],
    products: [] as any[],
    activeCategory: 0,
    activeSub: 0, // 0=该大分类全部
    catTree: [] as any[],
    itemCountText: '',
    todayWeekday: '',
    // 当前大分类的展示卡（后台「分类管理」里配，如来图定制）
    curCard: null as any,
  },

  onLoad(options: any) {
    this.shopId = Number(options.id || 1);
    this.mode = options.mode || 'pickup';
    const titles: any = { dine: '堂食', pickup: '打包', delivery: '外卖' };
    wx.setNavigationBarTitle({ title: titles[this.mode] || '菜单' });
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
      // 侧边栏用后台分类树（不是从商品反推）；同时带分类展示卡
      // 甜品按天卖：子标签全是星期名的分类（甜品）只保留「今天」那一个
      const displayTree = (catTree || []).map((p: any) => {
        let subs = (p.children || []).map((c: any) => ({ key: c.id, label: c.name }));
        const allWeekday = subs.length > 0 && subs.every((s: any) => WEEKDAY_NAMES.includes(s.label));
        if (allWeekday) {
          subs = subs.filter((s: any) => s.label === todayWeekday);
        }
        return { key: p.id, label: p.name, card: p.card || null, subs };
      });
      this.setData({ shop, catTree: displayTree, todayWeekday, allProducts: (products || []).map(toCard) });
      this.applyFilter();
    } finally {
      wx.hideLoading();
    }
  },

  applyFilter() {
    const { catTree, allProducts, activeCategory, activeSub, todayWeekday } = this.data;
    let curCat = activeCategory;
    let curSub = activeSub;
    if (!curCat && catTree.length) curCat = catTree[0].key;

    const node: any = catTree.find((c: any) => c.key === curCat);
    // 甜品：默认落到「今天」的星期；没有商品的日子照常显示（空态）
    if (node && (node.subs || []).length && !curSub) {
      const todaySub = (node.subs || []).find((s: any) => s.label === todayWeekday);
      curSub = (todaySub || node.subs[0]).key;
    }

    let filtered: any[] = [];
    if (node && (node.subs || []).length) {
      filtered = curSub ? allProducts.filter((c: any) => c._cat === curCat && c._sub === curSub) : allProducts.filter((c: any) => c._cat === curCat);
    } else {
      // 顶层直挂（蛋糕）或没有二级的分类：展示该分类下全部直挂商品
      filtered = allProducts.filter((c: any) => c._cat === curCat && !c._sub);
    }

    // 展示卡金额单位转换：分→元
    let curCard: any = node?.card || null;
    if (curCard && curCard.priceCents) {
      curCard = { ...curCard, priceYuan: String(curCard.priceCents / 100) };
    }
    this.setData({
      products: filtered,
      itemCountText: filtered.length ? `${filtered.length} 款` : '',
      activeCategory: curCat,
      activeSub: curSub,
      curCard,
    });
  },

  onSwitchCategory(e: any) {
    this.setData({ activeCategory: Number(e.currentTarget.dataset.id), activeSub: 0 });
    this.applyFilter();
  },

  onSwitchSub(e: any) {
    const cat = Number(e.currentTarget.dataset.cat);
    const sub = Number(e.currentTarget.dataset.id);
    const label = e.currentTarget.dataset.label;
    const todayWeekday = this.data.todayWeekday;
    // 甜品按天卖：不是今天的星期不允许切换（其它分类不受限）
    if (label && this.isDessert(cat) && label !== todayWeekday) {
      wx.showToast({ title: `甜品只在${label}供应，今天先看${todayWeekday}的`, icon: 'none' });
      return;
    }
    this.setData({ activeCategory: cat, activeSub: sub });
    this.applyFilter();
  },

  // 判断某大分类是否是甜品（甜品才有按天限制）
  isDessert(catId: number): boolean {
    const node = (this.data.catTree || []).find((c: any) => c.key === catId);
    return !!node && (node.subs || []).some((s: any) => WEEKDAY_NAMES.includes(s.label));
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

  onContact() {
    const phone = this.data.shop?.contactPhone;
    if (phone) {
      wx.makePhoneCall({ phoneNumber: phone });
    } else {
      wx.showToast({ title: '店主还没留电话', icon: 'none' });
    }
  },
  onCopyWechat() {
    const wxid = this.data.shop?.wechat;
    if (!wxid) {
      wx.showToast({ title: '店主还没填微信号', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: wxid,
      success: () => wx.showToast({ title: '微信号已复制，去微信添加', icon: 'none' }),
    });
  },
});
