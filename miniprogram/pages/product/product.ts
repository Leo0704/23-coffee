import { formatMoneySmart } from '../../utils/format';
import { api } from '../../services/api';
import { addToCart, upsertCart, startCheckout, cartTotalAfterUpsert, CartMode } from '../../utils/cart';
import { makeShare, makeTimeline } from '../../utils/share';

interface SpecItem { name: string; desc?: string; price: number }
interface Slot { time: string; label: string; dis?: boolean }
interface Product {
  id: number;
  name: string;
  category?: number;
  description?: string;
  mainImages: string[];
  basePrice: number;
  specConfig?: SpecItem[];
  shop: {
    id: number;
    name: string;
    contactPhone?: string;
    pickupStart?: string;
    pickupEnd?: string;
    _open?: string;
    _close?: string;
  };
}

// 与全局口径一致：整数元省略小数
const yuan = (cents: number) => formatMoneySmart(cents);
function asSpecs(raw: any): SpecItem[] {
  if (!raw) return [];
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter((s: any) => s && String(s.name || '').trim());
}
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function fmtDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// "HH:mm" -> 当天分钟数
function toMin(s: string): number {
  const [h, m] = (s || '').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}
function pad2(n: number) {
  return String(n).padStart(2, '0');
}
// 分钟数 -> "HH:mm"（不跨天）
function minToHHmm(min: number): string {
  return `${pad2(Math.floor(min / 60))}:${pad2(Math.round(min % 60))}`;
}

// 默认营业时间（店铺没配时兜底）
const DEFAULT_OPEN = '10:00';
const DEFAULT_CLOSE = '20:00';

// "HH:mm" 或 ISO 时间串（如 1970-01-01T10:00:00.000Z）→ "HH:mm"
function timeHHmm(v?: string): string {
  if (!v) return '';
  const m = String(v).match(/(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : '';
}

// 需要选"哪天"：仅预约类（后端 preorder=1，需提前备料/制作）才跨天选日期。
// 现做类 → 当天直接选当天时段；预约类 → 先选日期（最早明天）再选当天时段

Page({
  data: {
    product: null as Product | null,
    selectedSpec: '',
    quantity: 1,
    totalText: '',
    fromText: '',
    hasSpec: false,
    deliveryType: 1,
    // 需要选"哪天"时才用（慢做类）：哪天可订
    days: [] as { date: string; label: string; sub: string; status: string }[],
    selectedDate: '',
    dateTip: '',
    needDatePicker: false, // 慢做类需要先选日期（快做类只有今天，不显示日期条）
    // 时段 chips
    slots: [] as Slot[],
    selectedSlot: '',
    slotTip: '',
    needTime: true, // 是否必须选时段（堂食 false）
    // 交互文案
    timeCardTitle: '',
    slotCardTitle: '',
    // 饮品才有快捷备注（甜品不显示）：糖度一组、冰量一组，每组单选，再点一次取消
    isDrink: false,
    sugarNotes: ['无糖', '少糖', '标准'],
    // 冰量用数字落库（与 order_items.ice_level 对齐）；label 给人看，remark 进备注文案
    iceOptions: [
      { v: 1, label: '去冰', remark: '去冰' },
      { v: 2, label: '少冰', remark: '少冰' },
      { v: 3, label: '标准', remark: '标准冰' },
    ] as { v: number; label: string; remark: string }[],
    iceLevel: 0,
    sugarNote: '',
    // 冰热：0=不分 1=只有冰 2=冰热都有（分类继承）；temp 1=热 2=冰
    tempOption: 0,
    temp: 0,
    // 只有“冰热都有”才显示冰/热选择
    showTemp: false,
    submitting: false,
    // 仅联系下单（来图定制）：不选时间/规格，底部是联系老板
    contactOnly: false,
    // 堂食 + 蛋糕（预订单）：只展示，不预订不结算
    dineShowOnly: false,
    weekdayOff: false,
    weekdayName: '',
  },

  productId: 0,
  shopId: 1,
  // 模式由入口（菜单页）决定，进来后不可再改：
  // dine=堂食（不选时间，后端默认今天随做随取）/ pickup=自取打包 / delivery=外卖配送
  mode: 'pickup' as string,
  isPreorder: false,

  onLoad(options: any) {
    this.productId = Number(options.id);
    this.shopId = Number(options.shopId || 1);
    this.mode = options.mode || 'pickup';
    const deliveryType = this.mode === 'delivery' ? 2 : 1;
    const titles: Record<string, string> = { dine: '堂食', pickup: '到店取餐', delivery: '外卖配送' };
    wx.setNavigationBarTitle({ title: titles[this.mode] || '商品详情' });
    this.setData({ deliveryType, quantity: 1, selectedSlot: '', sugarNote: '', iceLevel: 0, temp: 0 });
    this.loadData();
  },

  // 快做类堂食（随做随吃）无需选时间；自取/外卖、以及慢做类（需提前制作）都要选时间
  needTime(): boolean {
    if (this.mode !== 'dine') return true;
    return this.isPreorder; // 堂食只有预约品才要选时间（实际堂食预约只展示不下单）
  },

  async loadData() {
    wx.showLoading({ title: '正在为你准备' });
    try {
      // 商品详情和产能两个请求并行发，不再排队等，减少 loading 转圈时间
      const [product, capacity] = (await Promise.all([
        api.getProduct(this.productId),
        this.needTime()
          ? api.getShopCapacityMonth(this.shopId, fmtDate(new Date()).slice(0, 7)).catch(() => null)
          : Promise.resolve(null),
      ])) as [any, any | null];
      const specs: SpecItem[] = asSpecs(product.specConfig);
      const prices = specs.map((s) => Number(s.price)).filter((n) => n > 0);
      const minPrice = prices.length ? Math.min(...prices) : product.basePrice;
      // 规格(尺寸)价格展示：给每个 spec 附带元单位的 priceYuan，供 WXML 渲染（价格存库为分）
      const displaySpecs = specs.map((s) => ({ ...s, priceYuan: yuan(s.price) }));
      const displayProduct = { ...product, specConfig: displaySpecs };

      // 预约只认小分类「需提前预约」
      this.isPreorder = product.preorder === 1;
      const contactOnly = product.contactOnly === 1;
      // 堂食 + 预约商品：只展示不下单
      const dineShowOnly = this.mode === 'dine' && this.isPreorder;
      const wd = product.weekday;
      const todayIdx = new Date().getDay();
      const weekdayOff = wd != null && Number(wd) !== todayIdx;
      const weekdayName = wd != null ? WEEK[Number(wd)] : '';
      const tempOption = Number(product.tempOption) === 2 ? 2 : Number(product.tempOption) === 1 ? 1 : 0;
      // 可选冰热的商品默认冰（大多数人点冰的，少一步操作）；只有冰的直接记 2；不分的记 0
      const temp = tempOption >= 1 ? 2 : 0;

      this.setData({
        product: displayProduct,
        contactOnly,
        dineShowOnly,
        weekdayOff,
        weekdayName,
        isDrink: !contactOnly && product.drink === 1,
        tempOption,
        showTemp: !contactOnly && tempOption === 2,
        temp,
        iceLevel: 0,
        hasSpec: new Set(prices).size > 1,
        fromText: yuan(minPrice),
        selectedSpec: specs[0]?.name || '',
      });

      this.updateTotal();
      this.renderSchedule(capacity);
    } finally {
      wx.hideLoading();
    }
  },

  // 生成"时段/日期"选择。与后端 assertSlotEligible 同口径：
  //  - 现做类（饮品/甜品）：只今天，不给日期卡，直接选今天的整点时段
  //  - 预定类（蛋糕）：明天起可选日期（最多 7 天），日期卡只显示日期+星期；再选当日整点时段
  renderSchedule(capacity: any | null) {
    if (this.data.contactOnly || this.data.dineShowOnly || this.data.weekdayOff) {
      this.setData({ days: [], selectedDate: '', needDatePicker: false, needTime: false, slots: [], selectedSlot: '', timeCardTitle: '', slotCardTitle: '', dateTip: '', slotTip: '' });
      return;
    }
    if (!this.needTime()) {
      this.setData({ days: [], selectedDate: '', needDatePicker: false, needTime: false, slots: [], selectedSlot: '', timeCardTitle: '', slotCardTitle: '', dateTip: '', slotTip: '' });
      return;
    }
    this.setData({ needTime: true });
    try {
      const shop = this.data.product?.shop;
      // 优先用后端给好的 HH:mm（_open/_close）；老接口没有才自己从 ISO 抓，避免 TIME 时区解析错判打烊
      const open = shop?._open || timeHHmm(shop?.pickupStart) || DEFAULT_OPEN;
      const close = shop?._close || timeHHmm(shop?.pickupEnd) || DEFAULT_CLOSE;
      const openMin = toMin(open);
      const closeMin = toMin(close);
      const now = new Date();
      const isDelivery = this.mode === 'delivery';
      const isPreorder = this.isPreorder;
      const todayStr = fmtDate(now);
      const dateCardTitle = isDelivery ? '哪天送到' : '哪天来取';
      const slotCardTitle = isDelivery ? '几点送到' : '几点来取';

      // 现做类：只今天，不给日期卡；今天从“最早可约整点”往营业结束列整点时段
      if (!isPreorder) {
        const eAbs = this.earliestAbsMin(now, 0.5, openMin, closeMin);
        const eTod = eAbs % 1440;
        const startFrom = Math.max(openMin, Math.ceil(eTod / 60) * 60);
        const slots = this.buildSlots(openMin, closeMin, startFrom, 60);
        const allClosed = eAbs >= 1440 || !slots.length; // 最早已过营业结束 → 今天约不了
        this.setData({
          needDatePicker: false,
          days: [],
          selectedDate: todayStr,
          slots: allClosed ? [] : slots,
          selectedSlot: '',
          timeCardTitle: dateCardTitle,
          slotCardTitle,
          dateTip: '',
          slotTip: allClosed
            ? (isDelivery ? '今天已打烊，无法再约配送，明天再来或联系店主' : '今天已打烊，明天再来或联系店主')
            : '',
        });
        return;
      }

      // 预定类（蛋糕）：最早可选日期。营业时间内 → 明天；已打烊（不再接单/备料）→ 后天
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const startDay = nowMin < closeMin ? 1 : 2;
      const earliestDateStr = this.addDays(todayStr, startDay);
      const rawDays: any[] = (capacity?.days || [])
        .filter((d: any) => d.date >= earliestDateStr)
        .slice(0, 7);
      if (!rawDays.length) {
        rawDays.push({ date: earliestDateStr, status: 'available', max: 999, remaining: 999 });
      }
      const days = rawDays.map((d: any) => {
        const dt = new Date(d.date.replace(/-/g, '/'));
        return {
          date: d.date,
          status: d.status,
          label: `${dt.getMonth() + 1}月${dt.getDate()}日`,
          sub: WEEK[dt.getDay()],
        };
      });
      const firstOk = days.find((x: any) => x.status === 'available');
      const selectedDate = firstOk ? firstOk.date : days[0].date;
      const noOkDay = days.length > 0 && !firstOk;

      // 非今天永远从开店整点开始列时段；选中日若非今天，直接全时段
      const slotStartFor = (dateStr: string) => openMin;
      this.setData({
        needDatePicker: true,
        days,
        selectedDate,
        slots: [],
        selectedSlot: '',
        timeCardTitle: dateCardTitle,
        slotCardTitle,
        dateTip: noOkDay ? '这几天都约满了，可以换一批日期看看' : '',
      });
      this.buildSlotsForDate(selectedDate, openMin, closeMin, now, slotStartFor);
    } catch {
      this.setData({ days: [], selectedDate: '', needDatePicker: false, slots: [], selectedSlot: '', slotTip: '' });
    }
  },

  // 最早可开始做/取的绝对分钟（从今天 0 点起算）：now + 制作小时；打烊后顺延次一营业日开始。与后端同口径
  earliestAbsMin(now: Date, bookHours: number, openMin: number, closeMin: number): number {
    const h = bookHours || 0;
    const abs = now.getHours() * 60 + now.getMinutes() + h * 60;
    let day = Math.floor(abs / 1440);
    let tod = abs % 1440;
    if (tod > closeMin) {
      day += 1;
      tod = openMin;
    } else if (tod < openMin) {
      tod = openMin;
    }
    return day * 1440 + tod;
  },

  // YYYY-MM-DD 加 n 天
  addDays(dateStr: string, n: number): string {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + n);
    return fmtDate(dt);
  },

  // 从 startFromMin（含）到 closeMin（不含）生成时段；step 分钟一段
  buildSlots(openMin: number, closeMin: number, startFromMin: number, step = 60): Slot[] {
    const startMin = Math.max(openMin, Math.ceil(startFromMin / step) * step);
    const slots: Slot[] = [];
    for (let t = startMin; t < closeMin; t += step) {
      slots.push({ time: minToHHmm(t), label: minToHHmm(t), dis: false });
    }
    return slots;
  },

  // 为指定日期生成该日可约时段（统一整点一小时一段）
  buildSlotsForDate(dateStr: string, openMin: number, closeMin: number, now: Date, slotStartFor: (date: string) => number) {
    const startFrom = slotStartFor(dateStr);
    const slots = this.buildSlots(openMin, closeMin, startFrom, 60);
    const today = fmtDate(now);
    this.setData({
      slots,
      selectedSlot: '',
      slotTip: slots.length
        ? ''
        : dateStr === today
          ? '今天已没有可选的时段了，换一天或问问店主吧'
          : '该时段已约满，换一天看看',
    });
  },

  onPickDate(e: any) {
    const { date, status } = e.currentTarget.dataset;
    if (status !== 'available') {
      wx.showToast({ title: status === 'closed' ? '这天休息' : '这天约满了，换一天吧', icon: 'none' });
      return;
    }
    this.setData({ selectedDate: date, selectedSlot: '' });
    // 所选日（永远非今天，预定类最早明天）：从开店整点起列该日营业时段
    const shop = this.data.product?.shop;
    const open = timeHHmm(shop?.pickupStart) || DEFAULT_OPEN;
    const close = timeHHmm(shop?.pickupEnd) || DEFAULT_CLOSE;
    const openMin = toMin(open);
    const closeMin = toMin(close);
    this.buildSlotsForDate(date, openMin, closeMin, new Date(), () => openMin);
  },

  onPickSlot(e: any) {
    const { time } = e.currentTarget.dataset;
    const slot = (this.data.slots || []).find((s: Slot) => s.time === time);
    if (!slot || slot.dis) return;
    this.setData({ selectedSlot: time });
  },

  // 选中规格或数量变化后，同步底部按钮上的价格。
  // 口径 = 当前商品合并进购物车后的整车合计（按钮金额 = 点「去结算」实际要付的），不再只显单件
  updateTotal() {
    const product = this.data.product;
    if (!product) return;
    const it = this.buildCurrentItem();
    const mode = (this.mode || 'pickup') as CartMode;
    const total = cartTotalAfterUpsert(product.shop.id, mode, {
      productId: it.productId, name: it.name, catName: it.catName, price: it.unitPrice,
      specName: it.specName, qty: it.qty, isPreorder: it.isPreorder,
      customOptions: it.customOptions,
      temp: it.temp, iceLevel: it.iceLevel,
      pickupDate: it.pickupDate, pickupTimeStart: it.pickupTimeStart, pickupTimeEnd: it.pickupTimeEnd,
    } as any);
    this.setData({ totalText: yuan(total) });
  },

  onPickSpec(e: any) {
    if (this.data.contactOnly || this.data.dineShowOnly || this.data.weekdayOff) return;
    this.setData({ selectedSpec: e.currentTarget.dataset.name });
    this.updateTotal();
  },

  onQtyMinus() {
    if (this.data.quantity <= 1) return;
    this.setData({ quantity: this.data.quantity - 1 });
    this.updateTotal();
  },

  onQtyPlus() {
    if (this.data.quantity >= 20) {
      wx.showToast({ title: '单次最多订 20 份，更多请联系店主', icon: 'none' });
      return;
    }
    this.setData({ quantity: this.data.quantity + 1 });
    this.updateTotal();
  },

  // 糖度/冰量各选一项，再点同一项 = 取消
  onPickSugar(e: any) {
    const name = e.currentTarget.dataset.name as string;
    this.setData({ sugarNote: this.data.sugarNote === name ? '' : name });
  },

  // 冰/热：只有“冰热都有”的分类才显示，单选，必选（默认冰）
  onPickTemp(e: any) {
    const v = Number(e.currentTarget.dataset.v) || 2;
    this.setData({ temp: v, iceLevel: v === 2 ? this.data.iceLevel : 0 });
    this.updateTotal();
  },

  // 冰量：1=去冰 2=少冰 3=标准，再点同一项 = 取消
  onPickIce(e: any) {
    const v = Number(e.currentTarget.dataset.v) || 0;
    this.setData({ iceLevel: this.data.iceLevel === v ? 0 : v });
    this.updateTotal();
  },

  // 把选中的糖度/冰热/冰量拼成备注文案：标准带上糖/冰字，避免单看"标准"不知道说的是哪项。
  // 这串文字只给做单的人看；扣料读的是 buildCurrentItem 里的结构化 temp/iceLevel。
  buildRemark(): string | undefined {
    const parts: string[] = [];
    if (this.data.temp === 1) parts.push('热');
    if (this.data.sugarNote) {
      parts.push(this.data.sugarNote === '标准' ? '标准糖' : this.data.sugarNote);
    }
    if (this.data.temp === 2 && this.data.iceLevel) {
      const ice = (this.data.iceOptions || []).find((o: any) => o.v === this.data.iceLevel);
      if (ice) parts.push(ice.remark);
    }
    return parts.length ? parts.join('、') : undefined;
  },

  onContactShop() {
    const shop = this.data.product?.shop;
    if (shop?.contactPhone) {
      wx.makePhoneCall({ phoneNumber: shop.contactPhone });
    } else {
      wx.showToast({ title: '店主还没留电话', icon: 'none' });
    }
  },
  onCopyWechat() {
    const shop = this.data.product?.shop;
    if (!shop?.wechat) {
      wx.showToast({ title: '店主还没填微信号', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: shop.wechat,
      success: () => wx.showToast({ title: '微信号已复制，去微信添加老板', icon: 'none' }),
    });
  },

  // 当前选择的商品快照（规格/数量/定制），供“加车 / 直接结算”复用
  buildCurrentItem(): any {
    const product = this.data.product!;
    const spec = (product.specConfig || []).find((s: SpecItem) => s.name === this.data.selectedSpec);
    const unitPrice = spec ? spec.price : product.basePrice;
    const item: any = {
      productId: product.id,
      name: product.name,
      catName: product.categoryRel?.parentName || product.categoryRel?.parent?.name || product.categoryRel?.name || '',
      specName: this.data.selectedSpec,
      qty: this.data.quantity,
      unitPrice,
      subtotal: unitPrice * this.data.quantity,
      customOptions: { message: this.buildRemark() },
      // 冰热/冰量走结构化字段：后端按 temp 分组扣耗材，不再解析备注文案
      temp: this.data.temp || 0,
      iceLevel: this.data.temp === 2 ? (this.data.iceLevel || 0) : 0,
      isPreorder: this.isPreorder ? 1 : 0,
      freeCupEligible: Number(product.freeCupEligible) === 1 ? 1 : 0,
    };
    if (this.needTime()) {
      item.pickupDate = this.data.selectedDate;
      item.pickupTimeStart = this.data.selectedSlot;
      const endMin = toMin(this.data.selectedSlot) + 59;
      item.pickupTimeEnd = minToHHmm(endMin);
    }
    return item;
  },

  // 加入购物车（仍留在本页可继续看别的）
  onAddCart() {
    if (this.data.weekdayOff) {
      wx.showToast({ title: `这款${this.data.weekdayName}才卖，今天先看看`, icon: 'none' });
      return;
    }
    if (!wx.getStorageSync('token')) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      setTimeout(() => wx.switchTab({ url: '/pages/profile/profile' }), 400);
      return;
    }
    if (this.needTime() && !this.data.selectedSlot) {
      wx.showToast({ title: this.mode === 'delivery' ? '先选一个送达时段' : '先选一个取餐时段', icon: 'none' });
      return;
    }
    const it = this.buildCurrentItem();
    addToCart(this.data.product!.shop.id, this.mode as any, {
      productId: it.productId, name: it.name, catName: it.catName, price: it.unitPrice,
      specName: it.specName, qty: it.qty, isPreorder: it.isPreorder,
      customOptions: it.customOptions,
      temp: it.temp, iceLevel: it.iceLevel,
      pickupDate: it.pickupDate, pickupTimeStart: it.pickupTimeStart, pickupTimeEnd: it.pickupTimeEnd,
    });
    wx.showToast({ title: '已加入购物车', icon: 'success' });
  },

  onBuyNow() {
    if (this.data.weekdayOff) {
      wx.showToast({ title: `这款${this.data.weekdayName}才卖，今天先看看`, icon: 'none' });
      return;
    }
    if (this.data.submitting) return;
    if (!wx.getStorageSync('token')) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      setTimeout(() => wx.switchTab({ url: '/pages/profile/profile' }), 400);
      return;
    }
    // 自取/外卖必须选时段
    if (this.needTime() && !this.data.selectedSlot) {
      wx.showToast({ title: this.mode === 'delivery' ? '先选一个送达时段' : '先选一个取餐时段', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    const it = this.buildCurrentItem();
    const shopId = this.data.product!.shop.id;
    const mode = (this.mode || 'pickup') as CartMode;
    upsertCart(shopId, mode, {
      productId: it.productId, name: it.name, catName: it.catName, price: it.unitPrice,
      specName: it.specName, qty: it.qty, isPreorder: it.isPreorder,
      customOptions: it.customOptions,
      temp: it.temp, iceLevel: it.iceLevel,
      pickupDate: it.pickupDate, pickupTimeStart: it.pickupTimeStart, pickupTimeEnd: it.pickupTimeEnd,
    });
    startCheckout(shopId, mode);
    wx.navigateTo({
      url: `/pages/order/preview?shopId=${shopId}`,
      complete: () => this.setData({ submitting: false }),
    });
  },

  // 商品页分享：带商品主图（转化最高的入口）。商品还没加载完时退回首页，不分享一个空页面
  onShareAppMessage() {
    const p = this.data.product;
    if (!p) return makeShare('23COFFEE · 手作甜与咖啡，来一杯？', '/pages/index/index');
    return makeShare(
      `${p.name} · 23COFFEE`,
      `/pages/product/product?id=${p.id}&shopId=${this.shopId}&mode=${this.mode}`,
      p.mainImages?.[0],
    );
  },
  onShareTimeline() {
    const p = this.data.product;
    if (!p) return makeTimeline('23COFFEE · 手作甜与咖啡，来一杯？');
    return makeTimeline(
      `${p.name} · 23COFFEE`,
      `id=${p.id}&shopId=${this.shopId}&mode=${this.mode}`,
      p.mainImages?.[0],
    );
  },
});
