import { formatMoneySmart } from '../../utils/format';
import { api } from '../../services/api';
import { getCart, saveCart, cartTotal, CartMode, startCheckout } from '../../utils/cart';
import { getDineTable, setDineTable, clearDineTable } from '../../utils/dine-table';
import { logWarn } from '../../utils/log';
import { track } from '../../utils/track';

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
// 三种消费方式的页标题；桌号失效后要把标题还原成它
const MODE_TITLES: any = { dine: '堂食', pickup: '打包', delivery: '外卖' };

function specPrices(p: any): number[] {
  const raw = p.specConfig;
  const arr = Array.isArray(raw) ? raw : [];
  return arr.map((s: any) => Number(s?.price)).filter((n: number) => n > 0);
}
// 星期甜品预约截止（店铺设置 HH:mm，缺省 18:00）：取货日前一天此时前须下单。
// 大白话：周二的甜品想提前订，最晚周一 18:00；过了只能周二进店买堂食库存。
function validCutoff(v: any): string {
  const s = String(v || '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : '18:00';
}
function weekdayPreorderClosed(wd: number | null, now: Date, cutoff: string): boolean {
  if (wd == null) return false;
  const diff = (wd - now.getDay() + 7) % 7;
  if (diff === 0) return false; // 今天供应的不算预约
  const [h, m] = cutoff.split(':').map(Number);
  const deadline = new Date(now);
  deadline.setDate(now.getDate() + diff - 1);
  deadline.setHours(h || 18, m || 0, 0, 0);
  return now.getTime() >= deadline.getTime();
}
function toCard(p: any, weekdayById: Map<number, number | null>, todayIdx: number, isMember: boolean, cutoff = '18:00', now = new Date()) {
  const rel = p.categoryRel || {};
  const isDirect = !rel.parentId;
  const prices = specPrices(p);
  const cents = prices.length ? Math.min(...prices) : (p.basePrice ?? p.priceCents ?? 0);
  const wd = isDirect ? null : (weekdayById.get(rel.id) ?? null);
  // 会员每杯立减：后端已按大分类开关算好 memberOffEligible/memberOffCents（未登录也下发金额）
  const offCents = Number(p.memberOffEligible) === 1 ? Math.max(0, Number(p.memberOffCents) || 0) : 0;
  return {
    id: p.id,
    name: p.name || p.title || '',
    priceYuan: formatMoneySmart(cents), // 统一金额口径：¥12.5 显示 12.5
    priceCents: cents,
    // 会员价 = 单杯原价 − 每杯立减；0 元兜底不倒贴
    memberOffEligible: offCents > 0 ? 1 : 0,
    memberPriceYuan: formatMoneySmart(Math.max(0, cents - offCents)),
    isMember: isMember ? 1 : 0,
    hasSpec: new Set(prices).size > 1,
    image: p.cover || (Array.isArray(p.mainImages) && p.mainImages[0]) || (Array.isArray(p.images) && p.images[0]) || '',
    isPreorder: 0, // 已下线：商品不再分预约类，预约看取货日（是否今日之后），本字段恒 0 仅兼容旧引用
    // 到店现货：stock=0 就是今日售罄；未来取货的预约单不看今日现货（详情页按所选日期判，见 effectiveSoldOut）
    soldOut: p.stock !== null && p.stock !== undefined && Number(p.stock) <= 0 ? 1 : 0,
    drink: p.drink === 1 ? 1 : 0,
    _cat: isDirect ? rel.id : rel.parentId,
    _catName: isDirect ? rel.name : (rel.parent?.name || rel.parentName || ''),
    _sub: isDirect ? 0 : rel.id,
    _subName: isDirect ? '' : (rel.name || ''),
    _direct: isDirect,
    _weekday: wd,
    // offDay = 今天不是取货日：快捷加购（默认今天取）不给，点进详情可提前订到那个星期几
    offDay: wd != null && wd !== todayIdx,
    // 非今日星期品的预约窗是否已截止（取货日前一天 cutoff 后关）；截止后只能当天进店买
    preorderClosed: weekdayPreorderClosed(wd, now, cutoff) ? 1 : 0,
    weekdayHint: wd == null ? '' : (wd === todayIdx ? '今日取货' : (weekdayPreorderClosed(wd, now, cutoff) ? `${WEEKDAY_NAMES[wd]}取货·预约已截止` : `${WEEKDAY_NAMES[wd]}取货·可预约至${WEEKDAY_NAMES[(wd + 6) % 7]}${cutoff}`)),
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
    // 扫桌码进来的桌号（0 = 没扫码）；页标题与下单都靠它
    tableNo: 0,
  },

  onLoad(options: any) {
    track('menu_view', { mode: (options && options.mode) || 'pickup' });
    this.shopId = Number(options.id || 1);
    this.mode = options.mode || 'pickup';
    const titles: any = MODE_TITLES;
    this.setData({ pageTitle: titles[this.mode] || '菜单', mode: this.mode });
    this.resolveDineTable();
    this.loadData();
  },

  onShow() {
    // 顾客已经开着小程序时再扫另一张桌的码：微信会复用已在栈里的菜单页，只触发 onShow。
    // 不在这里再查一次，就仍算旧桌号——顾客换了桌却记在旧桌上。
    this.resolveDineTable();
    this.refreshCart();
  },

  /**
   * 扫桌码进来的：把「待确认桌号」换成「本店 N 号桌」。
   * 三种情况：
   *  - 扫的是本店有效桌码 → 记下桌号，页标题改成「3 号桌」让顾客一眼确认没坐错
   *  - 扫了别的店/已撤销的桌码 → 提示一下，不阻断（顾客照样能点，只是不带桌号）
   *  - 没扫码自己进来的 → 继续用有效期内已有的桌号，没有就什么都不做
   *
   * pending（刚扫的）和 kept（缓存的）都向后端确认一次：店主撤桌或改小桌数后，
   * 本地缓存的桌号已经无效，不在这里查出来，顾客要填完一整单、点提交才被拒。
   */
  async resolveDineTable() {
    let pending = 0;
    try {
      pending = Number(wx.getStorageSync('dine:table:pending') || 0);
      // 先不删：校验请求失败（断网）时删了真桌码就找不回；等校验成功/明确无效后再清（见下方分支）
    } catch (e) { /* 读不到就当没扫码 */ }
    // 没扫码、但 4 小时内扫过（如从商品页退回菜单）：沿用旧桌号。
    // 但只在**本次就是堂食模式**时用：否则顾客扫过桌码后，4 小时内从首页点「打包」
    // 会被这个残留桌号拉回堂食，等于顾客选的模式被系统改掉。
    const target = pending || (this.mode === 'dine' ? getDineTable(this.shopId) : 0);
    if (!target) return;
    // 并发防覆盖：onLoad 和 onShow 都会调本函数，顾客连扫两张桌的码时
    // 先发的请求可能后返回。用序号让过期的那次结果作废，否则会把旧桌号写回去。
    // 注意：必须在「确定要发请求」之后才占号——否则上面那次空手返回也会占掉一个号，
    // 把 onLoad 正在飞的请求误判成过期，扫桌码就永远不生效了。
    const seq = ++this.dineSeq;
    try {
      const r: any = await api.checkDineTable(this.shopId, target);
      if (seq !== this.dineSeq) return; // 期间又扫了别的桌/切了模式，这次结果作废
      if (r && r.valid) {
        if (pending) { try { wx.removeStorageSync('dine:table:pending'); } catch (e) { /* ignore */ } }
        setDineTable(this.shopId, target);
        this.mode = 'dine'; // 扫桌码 = 堂食，不用顾客再选
        this.setData({ tableNo: target, pageTitle: `${target} 号桌`, mode: 'dine' });
      } else if (pending) {
        try { wx.removeStorageSync('dine:table:pending'); } catch (e) { /* ignore */ }
        // 刚扫的码无效：提示一句，不阻断（顾客照样能点，只是不带桌号）
        wx.showToast({ title: r?.message || '桌码无效', icon: 'none' });
      } else {
        // 缓存桌号已失效（店主撤桌/改小桌数）：静默清掉，不能拿旧桌号下单
        clearDineTable();
        this.setData({ tableNo: 0, pageTitle: MODE_TITLES[this.mode] || '菜单' });
      }
    } catch (e) {
      if (seq !== this.dineSeq) return;
      logWarn('menu', '桌码校验失败', e);
      // 网络失败不动已有桌号：宁可留着让后端在提交时兜底，也不清掉顾客真扫过的桌
      if (pending) wx.showToast({ title: '桌码确认失败，可正常点单', icon: 'none' });
    }
  },

  shopId: 1,
  mode: 'pickup' as string,
  dineSeq: 0,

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
    // 店主在后台点了「休息中/关闭」：菜单可以看，但不让顾客走到付款才被拒
    const shop = this.data.shop;
    if (shop && Number(shop.status) !== 1) {
      wx.showToast({ title: Number(shop.status) === 2 ? '本店暂时休息，暂停接单' : '本店已暂停营业', icon: 'none' });
      return;
    }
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
      else items[idx] = { ...items[idx], qty: Math.min(99, q) }; // 与详情页/结算页统一上限 99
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
      // 会员价（营销钩子）：金额已随商品下发（未登录也能看到）；这里只额外取「是不是会员」
      let isMember = false;
      if (wx.getStorageSync('token')) {
        try {
          const m: any = await api.getMember();
          isMember = m?.isMember === true;
        } catch (e) {
          logWarn('menu', '会员信息加载失败（菜单照常显示原价）', e);
        }
      }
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
        allProducts: (products || []).map((p: any) => toCard(p, weekdayById, todayIdx, isMember, validCutoff((shop as any)?.weekdayCutoff), today)),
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

    let filtered: any[] = [];
    if (node && (node.subs || []).length) {
      // 星期品任意一天都能提前订（取餐日为准），全部视图不再按今天隐藏
      filtered = curSub
        ? allProducts.filter((c: any) => c._cat === curCat && c._sub === curSub)
        : allProducts.filter((c: any) => c._cat === curCat);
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
