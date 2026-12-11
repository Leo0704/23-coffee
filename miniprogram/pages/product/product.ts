import { formatMoneySmart } from '../../utils/format';
import { api } from '../../services/api';
import { addToCart, upsertCart, startCheckout, cartTotalAfterUpsert, getCart, cartTotal, itemKey, CartMode } from '../../utils/cart';
import { makeShare, makeTimeline } from '../../utils/share';
import { track } from '../../utils/track';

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

// 星期品预约截止（店铺设置 HH:mm，缺省 18:00）：未来取货的单须在取货日前一天此时前下单。
// 大白话：周二的甜品最晚周一 18:00 订，过了只能周二进店买堂食库存（与后端 isWeekdayPreorderOpen 同口径）。
function validCutoff(v: any): string {
  const s = String(v || '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : '18:00';
}
function isPreorderDateClosed(ds: string, now: Date, cutoff: string): boolean {
  if (ds <= fmtDate(now)) return false; // 当天取货不算预约
  const [y, mo, d] = ds.split('-').map(Number);
  const deadline = new Date(y, mo - 1, d);
  deadline.setDate(deadline.getDate() - 1);
  const [h, mi] = cutoff.split(':').map(Number);
  deadline.setHours(h || 18, mi || 0, 0, 0);
  return now.getTime() >= deadline.getTime();
}

// 日期窗统一（与后端 assertSlotEligible 同口径）：今天起 7 天内可选，预约品最早明天起；
// 星期供应商品只给命中星期几的日子。区别只在最早日与当天时段下限，不再有“现做最多提前一天”。

Page({
  data: {
    product: null as Product | null,
    selectedSpec: '',
    quantity: 1,
    totalText: '',
    fromText: '',
    memberOffText: '', // 会员每杯便宜多少（空=不参与会员立减）
    memberPriceText: '',
    viewerIsMember: false,
    hasSpec: false,
    deliveryType: 1,
    // 需要选"哪天"时才用（慢做类）：哪天可订
    days: [] as { date: string; label: string; sub: string; status: string }[],
    selectedDate: '',
    dateTip: '',
    needDatePicker: false, // 需要先选日期时为 true（现做类=今天/明天，慢做类=明天起7天）
    // 时段 chips
    slots: [] as Slot[],
    selectedSlot: '',
    slotTip: '',
    needTime: true, // 是否必须选时段（堂食 false）
    // 交互文案
    timeCardTitle: '',
    slotCardTitle: '',
    // 饮品才有这些选项（甜品不显示）
    isDrink: false,
    // 糖度：三档，默认显式选中「标准」（单选，不再用空值代表标准）
    sugarNotes: ['标准', '少糖', '多糖'],
    sugarNote: '标准',
    // 杯型：全店统一 标准杯/大杯，大杯加价在店铺设置里配
    showCup: false,
    cupOptions: [] as string[],
    selectedCup: '',
    // 冰热：0=不分 1=只有冰 2=冰热都有 3=只有热；temp 1=热 2=冰
    tempOption: 0,
    temp: 0,
    // 只有“冰热都有”才显示冰/热选择
    showTemp: false,
    // 单一温度（只有冰/只有热）：不给选择器，但要明说——藏起来顾客会以为能选，到手发现是热的就投诉
    fixedTempLabel: '',
    fixedTempText: '',
    // 豆子：两种豆二选一，名字/加价来自店铺设置
    showBean: false,
    beanOptions: [] as { v: number; label: string; extra: number }[],
    selectedBean: 1,
    submitting: false,
    // 仅联系下单（来图定制）：不选时间/规格，底部是联系老板
    contactOnly: false,
    // 固定库存卖完：仍可看介绍，但不给加购/结算（后端 preview 也会拦）
    soldOut: 0,
    // 堂食 + 预约类（蛋糕）：只展示，不预订不结算
    dineShowOnly: false,
    // 堂食 + 非今日供应的星期品：不结算，但给「改走自取预约」入口（预约不占堂食库存）
    dinePreorderOnly: false,
    // 星期品下一次供应的预约窗已截止（取货日前一天 cutoff 已过）
    preorderClosed: false,
    weekdayCutoffText: '18:00',
    weekdayDeadlineText: '',
    todayWeekdayName: '',
    // 星期供应：只限制取餐日星期几（可提前订），不再按今天拦截下单
    weekdayOnly: false,
    weekdayName: '',
  },

  productId: 0,
  shopId: 1,
  // 模式由入口（菜单页）决定，进来后不可再改：
  // dine=堂食（不选时间，后端默认今天随做随取）/ pickup=自取打包 / delivery=外卖配送
  mode: 'pickup' as string,
  isPreorder: false,
  // 去结算往返标记：点过「去结算」才为 true，onShow 只在此后按购物车实况刷新金额
  //（首次浏览时当前配置本来就不在购物车里，不能误判成「已删除」）
  _wentToPreview: false,
  // 当前所选配置在确认页被删了：金额按购物车实况显示，且再点「去结算」只结购物车剩下的、不复活它
  _currentDeleted: false,
  // 今日现货售罄原始标记：data.soldOut 是「按当前所选日期是否售罄」的有效值（选明天时不拦今日售罄）
  _stockOut: false,
  _weekday: null as number | null,
  _weekdayCutoff: '18:00',

  onLoad(options: any) {
    this.productId = Number(options.id);
    this.shopId = Number(options.shopId || 1);
    this.mode = options.mode || 'pickup';
    const deliveryType = this.mode === 'delivery' ? 2 : 1;
    const titles: Record<string, string> = { dine: '堂食', pickup: '到店取餐', delivery: '外卖配送' };
    wx.setNavigationBarTitle({ title: titles[this.mode] || '商品详情' });
    this.setData({ deliveryType, quantity: 1, selectedSlot: '', sugarNote: '标准', temp: 0 });
    track('product_view', { id: this.productId });
    this.loadData();
  },

  /**
   * 详情页会员价钩子：与菜单同口径（后端下发 memberOffEligible/memberOffCents）。
   * 会员看到「会员价 + 原价划线」，非会员看到「会员 ¥X · 入会首杯免费」可点去充值。
   */
  async loadMemberHint(product: any, minPrice: number) {
    const off = Number(product?.memberOffEligible) === 1 ? Math.max(0, Number(product.memberOffCents) || 0) : 0;
    if (!off || product?.contactOnly === 1) {
      this.setData({ memberOffText: '' });
      return;
    }
    let isMember = false;
    if (wx.getStorageSync('token')) {
      try {
        const m: any = await api.getMember();
        isMember = !!m?.isMember;
      } catch (e) {
        /* 会员状态查不到按非会员展示，不影响下单 */
      }
    }
    this.setData({
      memberOffText: yuan(off),
      memberPriceText: yuan(Math.max(0, minPrice - off)),
      viewerIsMember: isMember,
    });
    if (!isMember) track('member_cta_view', { from: 'product' });
  },

  onMemberHint() {
    if (this.data.viewerIsMember) return;
    track('member_cta_click', { from: 'product' });
    wx.navigateTo({ url: '/pages/member-intro/member-intro' });
  },

  onShow() {
    // 从确认页返回时购物车可能已被删改（确认页删商品/改数量会同步写回购物车存储），按实况刷新底部金额：
    // - 当前所选配置还在车里：数量选择器对齐车里份数，再走 updateTotal 的整车合计口径（其他商品被删/改量也会反映）；
    // - 当前所选配置不在车里（多半是刚在确认页把它删了）：金额只按购物车实况显示，不再用 updateTotal
    //   的「假设把当前配置加回去」口径——那正是删完返回金额纹丝不动的原因；同时记 _currentDeleted，
    //   再点「去结算」只结购物车剩下的，不把删掉的这件复活。
    // 首次显示（还没点过去结算、或商品未加载完）不触发，维持原来的加载后计算。
    const product = this.data.product;
    if (!product || !this._wentToPreview) return;
    const mode = (this.mode || 'pickup') as CartMode;
    const row = this.buildCartRow();
    const items = getCart(product.shop.id, mode);
    const hit = items.find((x: any) => itemKey(x) === itemKey(row));
    if (!hit) {
      this._currentDeleted = true;
      this.setData({ totalText: yuan(cartTotal(items)) });
      return;
    }
    this._currentDeleted = false;
    if (hit.qty && hit.qty !== this.data.quantity) this.setData({ quantity: hit.qty });
    this.updateTotal();
  },

  // 当前所选日期是否算售罄：今日现货售罄只拦今天（选明天不拦，后端明天单也不占当天现货）
  effectiveSoldOut(selectedDate: string): number {
    if (!this._stockOut) return 0;
    const today = fmtDate(new Date());
    return (selectedDate || today) <= today ? 1 : 0;
  },

  // 快做类堂食（随做随吃）无需选时间；自取/外卖、以及慢做类（需提前制作）都要选时间
  needTime(): boolean {
    if (this.mode !== 'dine') return true;
    return false; // 堂食一律不选时间（今天进店买）；非今日星期品在堂食页只能改走自取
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

      // 预约不再看商品标签：所有商品当天可买、未来可订，预约与否看取货日；星期供应只限制取餐日星期几（含截止，见 renderSchedule）
      this.isPreorder = false;
      const contactOnly = product.contactOnly === 1;
      // 预约商品不占到店现货：现货 0 也允许预约；到店商品照旧判售罄
      // 现做类只放开到明天：今日售罄只拦今天的选择，选明天不拦（见 effectiveSoldOut）
      const soldOut = product.stock !== null && product.stock !== undefined && Number(product.stock) <= 0 ? 1 : 0;
      this._stockOut = soldOut === 1;
      const wd = product.weekday;
      this._weekday = wd != null ? Number(wd) : null;
      const todayIdx = new Date().getDay();
      const weekdayOnly = wd != null;
      const weekdayName = wd != null ? WEEK[Number(wd)] : '';
      // 堂食规则：今天供应的星期品正常买（扣堂食库存）；非今日的星期品只给改走自取预约的入口；
      // 预约类（蛋糕）维持只展示。今天是几先算清楚，标题卡和截止提示都要用。
      const todayWeekdayName = WEEK[todayIdx];
      const dinePreorderOnly = this.mode === 'dine' && weekdayOnly && Number(wd) !== todayIdx;
      const dineShowOnly = false; // 旧「堂食+预约类只展示」已废除：除仅联系定制外，堂食页非今日星期品走 dinePreorderOnly 的改自取入口
      const shopCfgWeekdayCutoff = validCutoff((product.shop || {}).weekdayCutoff);
      this._weekdayCutoff = shopCfgWeekdayCutoff;
      // 下一次供应日：今天供应的看 +7 天那次，非今日的看最近一次；已过截止点则预约窗关闭
      const daysUntilNext = weekdayOnly ? ((Number(wd) - todayIdx + 7) % 7 || 0) : 0;
      const nextDate = this.addDays(fmtDate(new Date()), daysUntilNext === 0 && weekdayOnly ? 7 : daysUntilNext);
      const preorderClosed = weekdayOnly && isPreorderDateClosed(nextDate, new Date(), shopCfgWeekdayCutoff);
      const tempOption = [0, 1, 2, 3].includes(Number(product.tempOption)) ? Number(product.tempOption) : 0;
      // 只有一种可能的直接定死（只有冰记 2、只有热记 1），顾客看不到选择器——但要明说（见 fixedTemp*）
      const temp = tempOption === 3 ? 1 : tempOption >= 1 ? 2 : 0;
      const fixedTempLabel = tempOption === 3 ? '热' : tempOption === 1 ? '冰' : '';
      const fixedTempText = tempOption === 3 ? '这款只有热的，没有冰的哦' : tempOption === 1 ? '这款只有冰的哦' : '';
      const shopCfg = product.shop || {};
      const largeCupExtra = Number(shopCfg.largeCupExtra) || 0;
      const cupOptions = Number(product.cupSize) === 1 && largeCupExtra > 0 ? ['标准杯', '大杯'] : [];
      const b1 = String(shopCfg.bean1Name || '').trim();
      const b2 = String(shopCfg.bean2Name || '').trim();
      const beanOptions = Number(product.beanOption) === 1 && b1 && b2
        ? [
            { v: 1, label: b1, extra: Number(shopCfg.bean1Extra) || 0 },
            { v: 2, label: b2, extra: Number(shopCfg.bean2Extra) || 0 },
          ]
        : [];

      this.setData({
        product: displayProduct,
        contactOnly,
        soldOut,
        dineShowOnly,
        dinePreorderOnly,
        preorderClosed,
        weekdayCutoffText: shopCfgWeekdayCutoff,
        weekdayDeadlineText: weekdayOnly ? `${WEEK[(Number(wd) + 6) % 7]}${shopCfgWeekdayCutoff}` : '',
        todayWeekdayName,
        weekdayOnly,
        weekdayName,
        isDrink: !contactOnly && product.drink === 1,
        tempOption,
        showTemp: !contactOnly && tempOption === 2,
        fixedTempLabel,
        fixedTempText,
        temp,
        showCup: !contactOnly && cupOptions.length > 0,
        cupOptions,
        selectedCup: cupOptions[0] || '',
        showBean: !contactOnly && beanOptions.length > 0,
        beanOptions,
        selectedBean: beanOptions[0]?.v || 1,
        hasSpec: new Set(prices).size > 1,
        fromText: yuan(minPrice),
        selectedSpec: cupOptions.length > 0 ? '' : (specs[0]?.name || ''),
      });
      this.loadMemberHint(product, minPrice);

      this.updateTotal();
      this.renderSchedule(capacity);
    } finally {
      wx.hideLoading();
    }
  },

  // 生成"时段/日期"选择。与后端 assertSlotEligible 同口径（统一窗：今天起 7 天，预约品最早明天）：
  //  - 现做类：今天起可选日期 + 当日整点时段（今天须晚于下单后 30 分钟）
  //  - 预定类（蛋糕）：明天起可选日期，再选当日整点时段；星期供应只留命中星期几的日子
  renderSchedule(capacity: any | null) {
    if (this.data.contactOnly || this.data.dineShowOnly || this.data.dinePreorderOnly) {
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

      // 现做类：与预约品同一日期窗（今天起 7 天内），区别只在最早日=今天且今天时段须晚于下单后 30 分钟。
      // 星期供应时日期只留命中星期几的日子。今天售罄只拦今天的选择，未来日期按产能日历状态置灰。
      if (!isPreorder) {
        const eAbs = this.earliestAbsMin(now, 0.5, openMin, closeMin);
        const eTod = eAbs % 1440;
        const startFromToday = Math.max(openMin, Math.ceil(eTod / 60) * 60);
        const todaySlots = eAbs >= 1440 ? [] : this.buildSlots(openMin, closeMin, startFromToday, 60);
        const days: any[] = [];
        for (let i = 0; i <= 7; i++) {
          const ds = this.addDays(todayStr, i);
          const dt = new Date(ds.replace(/-/g, '/'));
          if (this._weekday != null && dt.getDay() !== this._weekday) continue;
          // 星期品未来日期已过预约截止（取货日前一天 cutoff 后）的不给选，当天进店买堂食库存
          if (this._weekday != null && isPreorderDateClosed(ds, now, this._weekdayCutoff)) continue;
          const cap = ((capacity?.days || []) as any[]).find((d: any) => d.date === ds);
          days.push({ date: ds, label: i === 0 ? '今天' : `${dt.getMonth() + 1}月${dt.getDate()}日`, sub: WEEK[dt.getDay()], status: cap?.status || 'available' });
        }
        if (!days.length) {
          // 窗口内唯一的供应日已过截止：没有日期可选，别让下面 days[0] 空指针，底部按钮也会走已截止分支
          this.setData({
            needDatePicker: false,
            days: [],
            selectedDate: '',
            slots: [],
            selectedSlot: '',
            preorderClosed: true,
            soldOut: 0,
            timeCardTitle: dateCardTitle,
            slotCardTitle,
            dateTip: '',
            slotTip: `预约已截止（须在取货日前一天 ${this._weekdayCutoff} 前预订），当天进店买堂食库存`,
          });
          return;
        }
        const firstOk = days.find((x: any) => x.status === 'available');
        let selectedDate = firstOk ? firstOk.date : days[0].date;
        if (selectedDate === todayStr && !todaySlots.length) {
          const next = days.find((x: any) => x.date > todayStr && x.status === 'available');
          if (next) selectedDate = next.date;
        }
        this.setData({
          needDatePicker: true,
          days,
          selectedDate,
          slots: [],
          selectedSlot: '',
          soldOut: this.effectiveSoldOut(selectedDate),
          timeCardTitle: dateCardTitle,
          slotCardTitle,
          dateTip: '',
          slotTip: '',
        });
        this.buildSlotsForDate(selectedDate, openMin, closeMin, now, (ds) => (ds === todayStr ? startFromToday : openMin));
        return;
      }

      // 所有商品同一套日期选择（上方现做类分支）；旧「预定类最早明天」分支已删，预约只看取货日。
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
    this.setData({ selectedDate: date, selectedSlot: '', soldOut: this.effectiveSoldOut(date) });
    // 时段起点：所选日是今天（仅现做类可选今天）→ 从最早可取整点起；非今天 → 从开店整点起列该日全部时段
    const shop = this.data.product?.shop;
    const open = timeHHmm(shop?.pickupStart) || DEFAULT_OPEN;
    const close = timeHHmm(shop?.pickupEnd) || DEFAULT_CLOSE;
    const openMin = toMin(open);
    const closeMin = toMin(close);
    const now = new Date();
    const todayStr = fmtDate(now);
    const slotStartFor = (ds: string) => {
      if (ds !== todayStr) return openMin;
      const eAbs = this.earliestAbsMin(now, 0.5, openMin, closeMin);
      if (eAbs >= 1440) return closeMin;
      return Math.max(openMin, Math.ceil((eAbs % 1440) / 60) * 60);
    };
    this.buildSlotsForDate(date, openMin, closeMin, now, slotStartFor);
    // 换了日期 = 在重新配置当前商品，解除「确认页已删除」标记并恢复整车试算口径
    if (this._currentDeleted) this.updateTotal();
  },

  onPickSlot(e: any) {
    const { time } = e.currentTarget.dataset;
    const slot = (this.data.slots || []).find((s: Slot) => s.time === time);
    if (!slot || slot.dis) return;
    this.setData({ selectedSlot: time });
    // 换了时段 = 在重新配置当前商品，解除「确认页已删除」标记并恢复整车试算口径
    if (this._currentDeleted) this.updateTotal();
  },

  // 当前所选配置对应的购物车行（updateTotal 试算与 onShow 按行键找车内同款共用同一份构造，避免两处口径漂移）
  buildCartRow() {
    const it = this.buildCurrentItem();
    return {
      productId: it.productId, name: it.name, catName: it.catName, price: it.unitPrice,
      specName: it.specName, qty: it.qty, isPreorder: it.isPreorder,
      customOptions: it.customOptions,
      temp: it.temp, bean: it.bean, beanName: it.beanName,
      pickupDate: it.pickupDate, pickupTimeStart: it.pickupTimeStart, pickupTimeEnd: it.pickupTimeEnd,
    } as any;
  },

  // 选中规格或数量变化后，同步底部按钮上的价格。
  // 口径 = 当前商品合并进购物车后的整车合计（按钮金额 = 点「去结算」实际要付的），不再只显单件
  // 走到这里即在重新配置当前商品，「确认页已删除」标记随之失效。
  updateTotal() {
    const product = this.data.product;
    if (!product) return;
    this._currentDeleted = false;
    const mode = (this.mode || 'pickup') as CartMode;
    const total = cartTotalAfterUpsert(product.shop.id, mode, this.buildCartRow());
    this.setData({ totalText: yuan(total) });
  },

  onPickSpec(e: any) {
    if (this.data.contactOnly || this.data.dineShowOnly || this.data.dinePreorderOnly) return;
    this.setData({ selectedSpec: e.currentTarget.dataset.name });
    this.updateTotal();
  },

  onQtyMinus() {
    if (this.data.quantity <= 1) return;
    this.setData({ quantity: this.data.quantity - 1 });
    this.updateTotal();
  },

  onQtyPlus() {
    if (this.data.quantity >= 99) {
      wx.showToast({ title: '单次最多订 99 份，更多请联系店主', icon: 'none' });
      return;
    }
    this.setData({ quantity: this.data.quantity + 1 });
    this.updateTotal();
  },

  // 糖度：单选，默认「标准」；点已选不取消（没有“不选”态，避免空值与标准两套表示）
  onPickSugar(e: any) {
    const name = e.currentTarget.dataset.name as string;
    this.setData({ sugarNote: name });
    // 改了糖度 = 换了配置（行键含备注），解除「确认页已删除」标记并恢复整车试算口径
    if (this._currentDeleted) this.updateTotal();
  },

  // 杯型：标准杯 / 大杯，必选（默认标准杯）
  onPickCup(e: any) {
    const name = e.currentTarget.dataset.name as string;
    this.setData({ selectedCup: name });
    this.updateTotal();
  },

  // 冰/热：只有“冰热都有”的商品才显示，必选（默认冰）
  onPickTemp(e: any) {
    const v = Number(e.currentTarget.dataset.v) || 2;
    this.setData({ temp: v });
    this.updateTotal();
  },

  // 豆子：二选一，必选（默认第一种）
  onPickBean(e: any) {
    const v = Number(e.currentTarget.dataset.v) || 1;
    this.setData({ selectedBean: v });
    this.updateTotal();
  },

  // 备注文案：只给做单的人看（热、糖度、豆子）。
  // 扣料读的是 buildCurrentItem 里的结构化 temp，算价读的是结构化 bean。
  buildRemark(): string | undefined {
    const parts: string[] = [];
    if (this.data.temp === 1) parts.push('热');
    // 只有冰的商品备注里也写「冰」：与只有热的（上行恒标热）对称，确认页/小票上明示（冰热都有的选冰仍不标，冰是默认口径）
    else if (this.data.tempOption === 1 && this.data.temp === 2) parts.push('冰');
    if (this.data.isDrink && this.data.sugarNote) parts.push(this.data.sugarNote);
    const bean = (this.data.beanOptions || []).find((b: any) => b.v === this.data.selectedBean);
    if (this.data.showBean && bean) parts.push(bean.label);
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
    const shopCfg: any = product.shop || {};
    // 杯型优先（统一加价）；没有杯型才走商品自己的规格（蛋糕那种）
    const cup = this.data.showCup ? this.data.selectedCup : '';
    const specName = cup || this.data.selectedSpec;
    let unitPrice = product.basePrice;
    if (cup === '大杯') unitPrice += Number(shopCfg.largeCupExtra) || 0;
    else if (!cup && specName) {
      const spec = (product.specConfig || []).find((s: SpecItem) => s.name === specName);
      if (spec) unitPrice = spec.price;
    }
    const bean = this.data.showBean ? this.data.selectedBean : 0;
    const beanOpt = (this.data.beanOptions || []).find((b: any) => b.v === bean);
    if (beanOpt) unitPrice += Number(beanOpt.extra) || 0;
    const item: any = {
      productId: product.id,
      name: product.name,
      catName: product.categoryRel?.parentName || product.categoryRel?.parent?.name || product.categoryRel?.name || '',
      specName,
      qty: this.data.quantity,
      unitPrice,
      subtotal: unitPrice * this.data.quantity,
      customOptions: { message: this.buildRemark() },
      // 冰热/豆子走结构化字段：豆子影响单价；冰热落单供制单看，不再解析备注文案
      temp: this.data.temp || 0,
      bean,
      beanName: beanOpt?.label || '',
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

  // 堂食页进来的非今日星期品：切到「自取打包」预约流（重新加载走日期/时段选择）。
  // 预约单不占堂食库存，后端还会按截止点再验一次，界面放行不算数。
  onSwitchToPickup() {
    if (this.data.preorderClosed) {
      wx.showToast({ title: '这款预约已截止，当天进店再来看看', icon: 'none' });
      return;
    }
    this.mode = 'pickup';
    wx.setNavigationBarTitle({ title: '到店取餐' });
    this.setData({ deliveryType: 1, dinePreorderOnly: false, dineShowOnly: false, selectedSlot: '' });
    this.loadData();
  },

  // 加入购物车（仍留在本页可继续看别的）
  onAddCart() {
    if (this.data.dinePreorderOnly) {
      wx.showToast({ title: '非今日供应的甜品不能堂食，请改走自取预约', icon: 'none' });
      return;
    }
    if (this.data.preorderClosed) {
      wx.showToast({ title: '预约已截止，当天进店购买', icon: 'none' });
      return;
    }
    if (this.data.soldOut) {
      wx.showToast({ title: '这款今天已售罄，明天早点来', icon: 'none' });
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
      freeCupEligible: it.freeCupEligible,
      customOptions: it.customOptions,
      temp: it.temp, bean: it.bean, beanName: it.beanName,
      pickupDate: it.pickupDate, pickupTimeStart: it.pickupTimeStart, pickupTimeEnd: it.pickupTimeEnd,
    });
    wx.showToast({ title: '已加入购物车', icon: 'success' });
    // 显式加车即重新要这件：解除「确认页已删除」标记，金额回到整车试算口径
    this.updateTotal();
  },

  onBuyNow() {
    if (this.data.dinePreorderOnly) {
      wx.showToast({ title: '非今日供应的甜品不能堂食，请改走自取预约', icon: 'none' });
      return;
    }
    if (this.data.preorderClosed) {
      wx.showToast({ title: '预约已截止，当天进店购买', icon: 'none' });
      return;
    }
    if (this.data.soldOut) {
      wx.showToast({ title: '这款今天已售罄，明天早点来', icon: 'none' });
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
    const shopId = this.data.product!.shop.id;
    const mode = (this.mode || 'pickup') as CartMode;
    // 当前配置刚在确认页被删掉（_currentDeleted）：只结购物车剩下的，不把删掉的这件重新 upsert 回去，
    // 金额与按钮显示一致；购物车已空则提示空车、留在本页（可点「加入购物车」重新加）
    if (this._currentDeleted) {
      if (!startCheckout(shopId, mode)) {
        this.setData({ submitting: false });
        wx.showToast({ title: '购物车是空的', icon: 'none' });
        return;
      }
      this._wentToPreview = true;
      wx.navigateTo({
        url: `/pages/order/preview?shopId=${shopId}`,
        complete: () => this.setData({ submitting: false }),
      });
      return;
    }
    this._wentToPreview = true;
    const it = this.buildCurrentItem();
    upsertCart(shopId, mode, {
      productId: it.productId, name: it.name, catName: it.catName, price: it.unitPrice,
      specName: it.specName, qty: it.qty, isPreorder: it.isPreorder,
      freeCupEligible: it.freeCupEligible,
      customOptions: it.customOptions,
      temp: it.temp, bean: it.bean, beanName: it.beanName,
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
