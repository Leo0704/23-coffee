import { api } from '../../services/api';
import { ERR } from '../../utils/error-code';
import { askSubscribe, prefetchSubscribeTemplates } from '../../utils/subscribe';
import { clearCart, CartMode, getCheckoutDraft, saveCart, startCheckout, setCheckoutDraft } from '../../utils/cart';
import { wxPay } from '../../utils/pay';
import { logWarn } from '../../utils/log';
import { newIdemKey } from '../../utils/idempotency';
import { getDineTable } from '../../utils/dine-table';

/** 要拆单：预约+现做，或各件取餐日/时段不一致 */
function needSplit(items: any[]): boolean {
  if (!items || items.length < 2) return false;
  const hasPre = items.some((it) => Number(it.isPreorder) === 1);
  const hasInstant = items.some((it) => Number(it.isPreorder) !== 1);
  if (hasPre && hasInstant) return true;
  const keys = new Set(
    items.map((it) => `${it._pickupDate || it.pickupDate || ''}|${it._pickupStart || it.pickupTimeStart || ''}`),
  );
  return keys.size > 1;
}

Page({
  data: {
    items: [] as any[],
    totalAmount: 0,
    freightAmount: 0,
    discountAmount: 0,
    finalAmount: 0,
    pointsUsed: 0,
    pickupDate: '',
    pickupTimeStart: '',
    pickupTimeEnd: '',
    pickupText: '',
    deliveryType: 1,
    serveType: 2, // 消费方式：1堂食 2打包 3外卖
    tableNo: 0,   // 扫桌码带入的桌号（0 = 没扫码）
    addresses: [] as any[],
    addressId: 0,
    coupons: [] as any[],
    couponId: 0,
    balance: 0,
    discountRate: 1,
    canPayByBalance: false,
    submitting: false,
    needPhone: false, // 会员=手机号：未绑号不能下单，先引导一键绑定
    bindingPhone: false,
    isMixed: false, // 混合单（多交付日）→ 走后端 group 拆单一次付
    // 预约商品“改日期”弹层
    datePickOpen: false,
    datePickIdx: -1,
    datePickOptions: [] as any[],
  },

  onLoad(options: any) {
    // 预取订阅模板 ID：askSubscribe 必须在点击的同步栈里调 wx.requestSubscribeMessage，
    // 模板 ID 得提前拿到（详见 utils/subscribe.ts）
    prefetchSubscribeTemplates();
    const draft = getCheckoutDraft();
    let items: any[] = Array.isArray(draft?.items) ? draft!.items : [];
    if (!items.length) {
      try {
        items = JSON.parse(options.items || '[]');
        if (!Array.isArray(items)) items = [];
      } catch {
        items = [];
      }
    }
    if (!items.length) {
      wx.showToast({ title: '请先选择商品', icon: 'none' });
      setTimeout(() => {
        wx.navigateBack({
          delta: 1,
          fail: () => wx.switchTab({ url: '/pages/menu/menu' }),
        });
      }, 600);
      return;
    }
    this.shopId = Number(options.shopId) || draft?.shopId || items[0]?.shopId || 1;
    this.fromCart = draft ? draft.fromCart !== false : true;
    const deliveryType = draft?.deliveryType ?? (Number(options.deliveryType) || 1);
    // 消费方式（堂食/打包/外卖）：优先读结算草稿（菜单入口以前只传了 mode，URL 对不上）
    const serveMode = draft?.serveMode || options.serveMode || options.mode || (deliveryType === 2 ? 'delivery' : 'pickup');
    this.serveMode = serveMode;
    const serveType = serveMode === 'dine' ? 1 : serveMode === 'delivery' ? 3 : 2;
    // 混合单判定：同一单里既有预约商品又有现做商品（各带不同交付日）→ 走后端 /orders/group 拆单一次付
    const isMixed = needSplit(items);
    // 组装取餐时间展示文案（如“今天 14:00-15:00” / “9月8日 16:00-17:00”）
    const fromItem = (items || []).find((it: any) => it.pickupDate) || items[0] || {};
    const pickupDate = draft?.pickupDate || options.pickupDate || fromItem.pickupDate || '';
    const pickupTimeStart = draft?.pickupTimeStart || options.pickupTimeStart || fromItem.pickupTimeStart || '';
    const pickupTimeEnd = draft?.pickupTimeEnd || options.pickupTimeEnd || fromItem.pickupTimeEnd || '';
    let pickupText = '';
    if (pickupDate && pickupTimeStart) {
      const dt = new Date(pickupDate.replace(/-/g, '/'));
      const today = new Date();
      const dayLabel =
        pickupDate === `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
          ? '今天'
          : `${dt.getMonth() + 1}月${dt.getDate()}日`;
      pickupText = `${dayLabel} ${pickupTimeStart}${pickupTimeEnd ? '-' + pickupTimeEnd : ''}`;
    }
    this.setData({
      items: (items || []).map((it: any, i: number) => {
        const pd = it.pickupDate || '';
        const ps = it.pickupTimeStart || '';
        const pe = it.pickupTimeEnd || '';
        let pt = '';
        if (pd) {
          const dt = new Date(String(pd).slice(0, 10).replace(/-/g, '/'));
          const today = new Date();
          const dayLabel = String(pd).slice(0, 10) === `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}` ? '今天' : `${dt.getMonth() + 1}月${dt.getDate()}日`;
          pt = ps ? `${dayLabel} ${ps}` : dayLabel;
        }
        const opts = (it.customOptions && it.customOptions.message) || '';
        const bits = [it.specName, opts].filter(Boolean);
        return {
          ...it,
          lineId: it.lineId || ('i' + i),
          isPreorder: Number(it.isPreorder) === 1 ? 1 : 0,
          _pickupDate: pd,
          _pickupStart: ps,
          _pickupEnd: pe,
          _pickupText: pt,
          _desc: bits.join(' · '),
        };
      }),
      pickupDate,
      pickupTimeStart,
      pickupTimeEnd,
      pickupText,
      deliveryType,
      serveType,
      // 堂食才显示桌号；没扫码时为 0，页面会提示“可扫桌角二维码”
      tableNo: serveType === 1 ? getDineTable(this.shopId) : 0,
      isMixed,
    });
    // 混合单：金额由后端按拆单结果算，跳过整单 preview（preview 只支持单交付日）
    if (isMixed) {
      this.loadAddresses();
      this.loadCoupons();
      this.loadMember();
      this.checkPhone();
      this.computeLocalTotal();
    } else {
      this.loadCoupons();
      this.loadMember();
      this.checkPhone();
      if (serveType === 3) {
        // 外卖必须带地址才能算运费；地址还没拉到就请求会被后端 400
        this.loadAddresses().then(() => this.loadPreview());
      } else {
        this.loadAddresses();
        this.loadPreview();
      }
    }
  },

  // —— 混合单：预约商品“改交付日期”（明天起 7 天；时段沿用详情页已选，仅调整哪天）——
  openDatePick(e: any) {
    const idx = Number(e.currentTarget.dataset.idx);
    const opts: { date: string; label: string }[] = [];
    const today = new Date();
    for (let i = 1; i <= 7; i++) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
      const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      opts.push({ date, label: i === 1 ? `明天 ${d.getMonth() + 1}/${d.getDate()}` : `${d.getMonth() + 1}/${d.getDate()}` });
    }
    this.setData({ datePickIdx: idx, datePickOptions: opts, datePickOpen: true });
  },
  closeDatePick() {
    this.setData({ datePickOpen: false });
  },
  pickItemDate(e: any) {
    const date = e.currentTarget.dataset.date;
    const idx = this.data.datePickIdx;
    const items = (this.data.items || []).map((it: any, i: number) => ({
      ...it,
      ...(i === idx ? { _pickupDate: date, pickupDate: date } : {}),
    }));
    this.setData({ items, datePickOpen: false });
    this.computeLocalTotal();
    wx.showToast({ title: '日期已改，提交时生效', icon: 'none' });
  },

  // 混合单本地粗算金额（最终以后端 group 返回为准）：商品小计；余额支付是否可用走保守口径，避免误导
  async computeLocalTotal() {
    const items = this.data.items || [];
    const totalAmount = (items as any[]).reduce((s: number, it: any) => s + Number(it.subtotal || 0), 0);
    // 先给本地粗算（纯商品额），保证页面立刻有数字
    this.setData({
      totalAmount, freightAmount: 0, discountAmount: 0, finalAmount: totalAmount,
      canPayByBalance: this.canTrustBalance(totalAmount),
    });
    if (!this.data.isMixed) return;
    // 混合单的运费与券优惠由后端按拆单结果算。不试算的话：外卖单页面少显示运费（实付比显示的多）、
    // 用券时也看不到优惠行 —— 顾客在付款前无法核对金额。用已有的 /orders/group/preview 拿真实数字，
    // 失败（含后端拒绝该券）时保留本地粗算并留日志。
    try {
      const q: any = await api.previewOrderGroup(this.buildPayload());
      if (q && q.ok !== false) {
        const final = Number(q.finalAmount ?? totalAmount);
        this.setData({
          totalAmount: Number(q.totalAmount ?? totalAmount),
          freightAmount: Number(q.freightAmount || 0),
          discountAmount: Number(q.discountAmount || 0),
          finalAmount: final,
          canPayByBalance: this.canTrustBalance(final),
        });
      } else if (q?.message) {
        logWarn('checkout', `组合单试算未通过：${q.message}`);
      }
    } catch (e) {
      logWarn('checkout', '组合单试算失败，暂用本地粗算', e);
    }
  },

  // 余额支付可用性（保守）：混合单若含配送/运费未定（serveType=3），不预先承诺余额支付，实付以提交后后端结算为准；其余按已算金额判断。
  // 会员 9 折：实际按折后扣款（后端接口负责），预检用同一口径折后应付
  canTrustBalance(amount: number, balance = this.data.balance): boolean {
    const a = this.discounted(amount);
    if (a <= 0) return false;
    if (this.data.isMixed && this.data.serveType === 3) return false;
    return Number(balance) >= a;
  },

  /** 折后应付：会员 9 折用户按 discountRate 折算（后端返回；无折扣=1），与后端扣款口径一致 */
  discounted(amount: number): number {
    const rate = this.data.discountRate != null ? Number(this.data.discountRate) : 1;
    return Math.round((Number(amount) || 0) * rate);
  },

  // 所选券被后端拒绝时回退“未选券”：清选中 → 重拉可用列表 → 按无券重算金额
  resetCoupon() {
    this.setData({ couponId: 0 });
    this.loadCoupons();
    this.recalc();
  },

  // 会员=手机号：先看自己绑没绑号；没绑则提示先绑才能下单
  async checkPhone() {
    try {
      const me: any = await api.getMe();
      this.setData({ needPhone: !me.phone });
    } catch (e) { logWarn('checkout', '手机号状态加载失败', e); }
  },

  // 微信一键获取手机号（按钮 open-type=getPhoneNumber 回调）
  onGetPhone(e: any) {
    const code = e.detail?.code;
    if (!code) return; // 用户取消，不打扰
    this.setData({ bindingPhone: true });
    api.bindPhone(code)
      .then(() => {
        this.setData({ needPhone: false });
        wx.showToast({ title: '绑定成功，可以下单了', icon: 'success' });
        this.loadPreview();
      })
      .catch(() => wx.showToast({ title: '绑定失败，请重试', icon: 'none' }))
      .finally(() => this.setData({ bindingPhone: false }));
  },

  async loadMember() {
    try {
      const m: any = await api.getMember();
      const balance = m.balance || 0;
      const discountRate = m.discountRate != null ? Number(m.discountRate) : 1;
      const amount = this.data.finalAmount || 0;
      this.setData({ balance, discountRate, canPayByBalance: this.canTrustBalance(amount, balance) });
    } catch (e) { logWarn('checkout', '余额加载失败', e); }
  },

  shopId: 1,
  serveMode: 'pickup' as string,
  fromCart: false,

  // 幂等键：同一次「提交意图」的重试必须复用同一个 key —— 否则「单已建好、但响应在回程丢了」时，
  // 用户再点一次会建出第二张单（两次扣库存、两张待付款）。只在**建单成功之后**轮换；
  // 失败必须保留，这样重试才能被后端的幂等缓存认出来。
  // 注：这条规则在管理后台侧有 vitest 单测（admin/src/utils/idempotency.test.ts）；
  // 小程序目录下不放测试文件（会被微信开发者工具打进发行包里），所以这里保持内联实现。
  idemKey: '' as string,
  idemForCreate(): string {
    if (!this.idemKey) this.idemKey = newIdemKey();
    return this.idemKey;
  },

  async loadAddresses() {
    try {
      const list = (await api.listAddresses()) as any[];
      const prefer = Number(wx.getStorageSync('checkout:addressId') || 0);
      if (prefer) try { wx.removeStorageSync('checkout:addressId'); } catch (e) { logWarn('checkout', '地址预选标记清除失败', e); }
      const hit = prefer ? (list || []).find((a: any) => Number(a.id) === prefer) : null;
      const keep = this.data.addressId
        ? (list || []).find((a: any) => Number(a.id) === Number(this.data.addressId))
        : null;
      const def = hit || keep || (list || []).find((a: any) => a.isDefault) || (list || [])[0];
      const addressId = def?.id || 0;
      const changed = Number(addressId) !== Number(this.data.addressId);
      this.setData({ addresses: list || [], addressId });
      if (this.data.serveType === 3 && addressId && (prefer || changed || !this.data.finalAmount)) this.loadPreview();
    } catch (e) { logWarn('checkout', '地址列表加载失败', e); }
  },

  // 只拉“可用”的券给下单页选，金额算成中文文案
  async loadCoupons() {
    try {
      const raw = (await api.getMyCoupons()) as any[];
      const yuan = (n: number) => (n / 100).toString();
      const coupons = (raw || [])
        .filter((c: any) => c.usable)
        .map((c: any) => {
          let disp = '';
          if (c.type === 4) disp = '免单券 · 整单免单';
          else if (c.type === 5) disp = `${Math.round(Number(c.discountRate || 1) * 100)} 折券`;
          else if (c.type === 6) disp = (c.name ? c.name + ' · ' : '') + '兑换券';
          else disp = `¥${yuan(c.discountCents)} · ${c.thresholdCents ? '满' + yuan(c.thresholdCents) + '用' : '无门槛'}`;
          return {
            id: c.id,
            type: c.type,
            thresholdCents: c.thresholdCents || 0,
            disp,
          };
        })
        // 混合单支持组级用券（后端分摊），仅兑换券（type=6）不支持混合单：后端会拒绝，前端直接藏
        .filter((c: any) => !(this.data.isMixed && c.type === 6));
      this.setData({ coupons });
    } catch (e) { logWarn('checkout', '优惠券加载失败', e); }
  },

  buildPayload() {
    return {
      shopId: this.shopId,
      items: this.data.items.map((it: any) => ({
        productId: Number(it.productId),
        specName: it.specName || undefined,
        qty: Math.max(1, Number(it.qty) || 1),
        customOptions: it.customOptions,
        pickupDate: it._pickupDate || undefined,
        pickupTimeStart: it._pickupStart || undefined,
        pickupTimeEnd: it._pickupEnd || undefined,
      })),
      pickupDate: this.data.pickupDate || undefined,
      pickupTimeStart: this.data.pickupTimeStart || undefined,
      pickupTimeEnd: this.data.pickupTimeEnd || undefined,
      deliveryType: this.data.deliveryType,
      // 消费方式直传后端（不再经 serveMode 字符串），后端按 1/2/3 处理
      serveType: this.data.serveType,
      // 堂食桌号（扫桌码带入）；没扫码/非堂食时后端会忽略。
      // 4 小时有效期的判断在 utils/dine-table 里，过期自然变 0。
      tableNo: this.data.serveType === 1 ? (getDineTable(this.shopId) || undefined) : undefined,
      addressId: this.data.serveType === 3 && this.data.addressId ? this.data.addressId : undefined,
      couponId: this.data.couponId || undefined,
    };
  },

  // 金额重算：混合单无后端 preview，本地算小计；普通单走后端 preview（失败返回 false）
  recalc() {
    if (this.data.isMixed) this.computeLocalTotal();
    else this.loadPreview();
  },

  async loadPreview(): Promise<boolean> {
    if (this.data.serveType === 3 && !this.data.addressId) {
      this.computeLocalTotal();
      return false;
    }
    try {
      const data: any = await api.previewOrder(this.buildPayload());
      const amount = data.finalAmount || 0;
      const patch: any = { ...data, canPayByBalance: this.canTrustBalance(amount) };
      delete patch.items;
      this.setData(patch);
      return true;
    } catch (e: any) {
      wx.showToast({ title: e?.message || '获取价格失败，请重试', icon: 'none' });
      // 后端拒绝所选券（过期/门槛/券内无此商品等）：回退到“未选券”并重算，不残留一把显示已选但实际无效的券
      if (this.data.couponId && typeof e?.message === 'string' && e.message.includes('券')) this.resetCoupon();
      return false;
    }
  },

  onPickAddress(e: any) {
    this.setData({ addressId: Number(e.currentTarget.dataset.id) });
    this.recalc();
  },

  onPickCoupon(e: any) {
    const id = Number(e.currentTarget.dataset.id);
    const min = Number(e.currentTarget.dataset.min) || 0;
    if (id && min > this.data.totalAmount) {
      wx.showToast({ title: '还差一点才能用这张券', icon: 'none' });
      return;
    }
    // 再点已选中的券 = 取消使用
    this.setData({
      couponId: this.data.couponId === id ? 0 : id,
    });
    this.recalc();
  },

  onItemQty(e: any) {
    const idx = Number(e.currentTarget.dataset.idx);
    const delta = Number(e.currentTarget.dataset.delta) || 0;
    const del = !!e.currentTarget.dataset.del;
    const items = (this.data.items || []).slice();
    if (idx < 0 || idx >= items.length) return;
    if (del || (items[idx].qty || 1) + delta <= 0) {
      items.splice(idx, 1);
    } else {
      const it = items[idx];
      const qty = Math.min(99, (it.qty || 1) + delta);
      const unit = it.unitPrice || it.price || 0;
      items[idx] = { ...it, qty, subtotal: unit * qty };
    }
    if (!items.length) {
      if (this.fromCart) clearCart(this.shopId, (this.serveMode || 'pickup') as CartMode);
      wx.showToast({ title: '已清空', icon: 'none' });
      setTimeout(() => wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/menu/menu' }) }), 400);
      return;
    }
    const isMixed = needSplit(items);
    const prevMixed = this.data.isMixed;
    this.setData({ items, isMixed });
    // 结构在单/组间翻转后，原选中券可能不再适用（type6 兑换券只在非组单可用）：重置选中并重拉可用券
    if (isMixed !== prevMixed) {
      this.setData({ couponId: 0 });
      this.loadCoupons();
    }
    this.syncCart(items);
    this.recalc();
  },

  syncCart(items: any[]) {
    const mode = (this.serveMode || 'pickup') as CartMode;
    const mapped = items.map((it: any) => ({
      productId: it.productId,
      name: it.name,
      catName: it.catName || '',
      price: it.unitPrice || it.price || 0,
      specName: it.specName,
      qty: it.qty,
      isPreorder: it.isPreorder,
      customOptions: it.customOptions,
      pickupDate: it._pickupDate || it.pickupDate,
      pickupTimeStart: it._pickupStart || it.pickupTimeStart,
      pickupTimeEnd: it._pickupEnd || it.pickupTimeEnd,
    }));
    if (this.fromCart) {
      saveCart(this.shopId, mode, mapped);
      startCheckout(this.shopId, mode);
      return;
    }
    const dated = mapped.find((it: any) => it.pickupDate) || mapped[0];
    setCheckoutDraft({
      shopId: this.shopId,
      serveMode: mode,
      deliveryType: mode === 'delivery' ? 2 : 1,
      fromCart: false,
      items: mapped.map((it: any) => ({ ...it, unitPrice: it.price, subtotal: (it.price || 0) * (it.qty || 0) })),
      pickupDate: dated?.pickupDate,
      pickupTimeStart: dated?.pickupTimeStart,
      pickupTimeEnd: dated?.pickupTimeEnd,
    });
  },

  onShow() {
    this.loadMember();
    if (this.data.serveType !== 3) return;
    const comingBack = !!wx.getStorageSync('checkout:addressId');
    if (comingBack || !(this.data.addresses || []).length) this.loadAddresses();
  },

  onGoRecharge() {
    wx.navigateTo({ url: '/pages/member/member?recharge=1' });
  },

  onAddAddress() {
    wx.navigateTo({ url: '/pages/address/address?pick=1' });
  },

  async onSubmit() {
    if (this.data.submitting) return;
    if (!wx.getStorageSync('token')) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      setTimeout(() => wx.switchTab({ url: '/pages/profile/profile' }), 400);
      return;
    }
    if (this.data.serveType === 3 && !this.data.addressId) {
      wx.showToast({ title: '配送上门需要先选收货地址', icon: 'none' });
      return;
    }
    if (this.data.serveType === 1 && !this.data.tableNo) {
      // 堂食但没桌号（自己从首页进堂食、没扫桌码）：不阻断——店主可以现场问一句。
      // 只提醒一句，避免顾客以为“少填了什么”而卡住。
      wx.showToast({ title: '未识别桌号，可扫桌角二维码', icon: 'none' });
    }
    this.setData({ submitting: true });
    let createdOrderId = 0;
    let createdGroupId = 0;
    try {
      await askSubscribe();
      if (this.data.isMixed) {
        const group: any = await api.createOrderGroup(this.buildPayload(), this.idemForCreate());
        this.idemKey = ''; // 建单已成功 → 下次提交是新的意图，换一把 key
        createdGroupId = group.groupId;
        if (this.fromCart) clearCart(this.shopId, (this.serveMode || 'pickup') as CartMode);
        if ((group.finalAmount || 0) <= 0) {
          this.leavePay('/pages/order/list');
          return;
        }
        // 余额支付判定用服务端真实应付（含运费/券后），不用本地估算——防「看着够、提交说不够」
        if (this.data.balance >= (Number(group.finalAmount) || 0)) {
          await api.payOrderGroupWithBalance(group.groupId);
          wx.showToast({ title: '余额支付成功', icon: 'success' });
          this.leavePay('/pages/order/list');
          return;
        }
        const pay: any = await api.payOrderGroup(group.groupId);
        this.payThenLeave(pay.payParams, '/pages/order/list', '/pages/order/list');
        return;
      }
      const order: any = await api.createOrder(this.buildPayload(), this.idemForCreate());
      this.idemKey = ''; // 建单已成功 → 下次提交是新的意图，换一把 key
      createdOrderId = order.orderId;
      if (this.fromCart) clearCart(this.shopId, (this.serveMode || 'pickup') as CartMode);
      const resultUrl = `/pages/order/result?id=${order.orderId}`;
      if ((order.finalAmount || 0) <= 0) {
        this.leavePay(resultUrl);
        return;
      }
      if (this.data.canPayByBalance) {
        await api.payOrderWithBalance(order.orderId);
        this.leavePay(resultUrl);
        return;
      }
      const pay: any = await api.payOrder(order.orderId);
      this.payThenLeave(pay.payParams, resultUrl, resultUrl);
    } catch (e: any) {
      const code = e?.code ?? e?.data?.code;
      // 22004 = 未绑手机号（PHONE_VERIFICATION_FAILED）。
      // 旧代码判的是 20002，那是 JWT_EXPIRED，而且已被请求层归进 AUTH_ERROR_CODES 拦走跳「我的」，
      // 所以这个分支根本不可达：未绑号用户只看到“请重新登录”，绑号引导永不出现。
      if (code === ERR.PHONE_VERIFICATION_FAILED) {
        this.setData({ needPhone: true, submitting: false });
        wx.showModal({
          title: '需先绑定手机号',
          content: '为保障订单与会员权益，首次下单需授权手机号。请点页面上的「一键绑定手机号」。',
          confirmText: '去绑定',
          success: (r) => {
            if (!r.confirm) return;
            wx.pageScrollTo({
              selector: '.pv-bind-phone',
              duration: 200,
              fail: () => wx.showToast({ title: '请点页面上的「一键绑定手机号」', icon: 'none' }),
            });
          },
        });
        return;
      }
      // 单已经建出来：离开确认页去订单里付，避免再点一次又建一单，按钮也不会一直「支付中」
      if (createdOrderId) {
        wx.showToast({ title: e?.message || '请在订单里继续支付', icon: 'none' });
        this.leavePay(`/pages/order/result?id=${createdOrderId}`);
        return;
      }
      if (createdGroupId) {
        wx.showToast({ title: e?.message || '请在订单里继续支付', icon: 'none' });
        this.leavePay('/pages/order/list');
        return;
      }
      this.setData({ submitting: false });
      // 提交时才校验的券（混合单不走 preview）：被后端拒绝则回退未选态，避免按钮高亮但实际无效
      if (this.data.couponId && typeof e?.message === 'string' && e.message.includes('券')) this.resetCoupon();
      wx.showToast({ title: e?.message || '下单失败，请重试', icon: 'none' });
    }
  },

  leavePay(url: string) {
    this.setData({ submitting: false });
    wx.redirectTo({ url, fail: () => wx.reLaunch({ url: '/pages/order/list' }) });
  },

  // 下单后调起支付。订单此时已创建，无论支付结果如何都跳走（留在结算页没有意义）。
  payThenLeave(p: any, okUrl: string, failUrl: string) {
    const started = wxPay(p, {
      onSuccess: () => this.leavePay(okUrl),
      onFail: (err, cancelled) => {
        wx.showToast({
          title: cancelled ? '支付未完成，可在订单里继续付' : '支付失败，可在订单里继续付',
          icon: 'none',
        });
        this.leavePay(failUrl);
      },
      onFinally: () => this.setData({ submitting: false }),
    });
    if (!started) {
      wx.showToast({ title: '支付未拉起，请在订单里继续付', icon: 'none' });
      this.setData({ submitting: false });
      this.leavePay(failUrl);
    }
  },
});
