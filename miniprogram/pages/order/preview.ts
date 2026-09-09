import { api } from '../../services/api';
import { askSubscribe } from '../../utils/subscribe';
import { newIdemKey } from '../../utils/idempotency';
import { clearCart, CartMode, getCheckoutDraft, saveCart, startCheckout, setCheckoutDraft } from '../../utils/cart';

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
    pickupDate: '',
    pickupTimeStart: '',
    pickupTimeEnd: '',
    pickupText: '',
    deliveryType: 1,
    serveType: 2, // 消费方式：1堂食 2打包 3外卖
    addresses: [] as any[],
    addressId: 0,
    submitting: false,
    needPhone: false, // 未绑号不能下单，先引导一键绑定
    bindingPhone: false,
    isMixed: false, // 混合单（多交付日）→ 走后端 group 拆单一次付
    groupEstimateMessage: '', // 混合单试算失败原因（如某子单不足起送价）
    groupSubHint: '', // 混合单试算副标题（交付次数）
    usePoints: 1,
    couponId: 0,
    coupons: [] as any[],
    breakdown: null as any,
    needPoints: 0,
    // 预约商品“改日期”弹层
    datePickOpen: false,
    datePickIdx: -1,
    datePickOptions: [] as any[],
  },

  onLoad(options: any) {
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
      isMixed,
    });
    // 混合单：金额由后端按拆单结果算，跳过整单 preview（preview 只支持单交付日）
    this.loadCoupons();
    if (isMixed) {
      this.loadAddresses();
      this.checkPhone();
      this.computeLocalTotal();
    } else {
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

  // 混合单金额：改期后异步调服务端试算（逐子单算运费/校验起送价），本地先粗算兒底
  computeLocalTotal() {
    const items = this.data.items || [];
    const totalAmount = (items as any[]).reduce((s: number, it: any) => s + Number(it.subtotal || 0), 0);
    this.setData({
      totalAmount, freightAmount: 0, discountAmount: 0, finalAmount: totalAmount,
    });
    if (this.data.isMixed) this.refreshGroupEstimate();
  },

  // 混合单服务端试算：展示真实运费合计与各子单金额；某子单不足起送价时提前拦截
  async refreshGroupEstimate() {
    try {
      const est: any = await api.previewOrderGroup(this.buildPayload());
      if (this.data.isMixed) {
        this.setData({
          totalAmount: est.totalAmount,
          freightAmount: est.freightAmount,
          discountAmount: est.discountAmount || 0,
          finalAmount: est.finalAmount,
          groupEstimateMessage: est.ok ? '' : est.message,
          groupSubHint: est.mixed ? `${est.subCount} 次交付合计` : '',
        });
      }
    } catch {}
  },

  // 先看自己绑没绑号；没绑则提示先绑才能下单
  async checkPhone() {
    try {
      const me: any = await api.getMe();
      this.setData({ needPhone: !me.phone });
    } catch {}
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

  shopId: 1,
  serveMode: 'pickup' as string,
  fromCart: false,

  async loadAddresses() {
    try {
      const list = (await api.listAddresses()) as any[];
      const prefer = Number(wx.getStorageSync('checkout:addressId') || 0);
      if (prefer) try { wx.removeStorageSync('checkout:addressId'); } catch {}
      const hit = prefer ? (list || []).find((a: any) => Number(a.id) === prefer) : null;
      const keep = this.data.addressId
        ? (list || []).find((a: any) => Number(a.id) === Number(this.data.addressId))
        : null;
      const def = hit || keep || (list || []).find((a: any) => a.isDefault) || (list || [])[0];
      const addressId = def?.id || 0;
      const changed = Number(addressId) !== Number(this.data.addressId);
      this.setData({ addresses: list || [], addressId });
      if (this.data.serveType === 3 && addressId && (prefer || changed || !this.data.finalAmount)) this.loadPreview();
    } catch {}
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
      addressId: this.data.serveType === 3 && this.data.addressId ? this.data.addressId : undefined,
      couponId: this.data.couponId || undefined,
      usePoints: this.data.usePoints ? 1 : 0,
    };
  },

  // 金额重算：混合单无后端 preview，本地算小计；普通单走后端 preview（失败返回 false）
  recalc() {
    if (this.data.isMixed) this.computeLocalTotal();
    else this.loadPreview();
  },

  async loadCoupons() {
    try {
      const list: any = await api.memberCoupons();
      const usable = (Array.isArray(list) ? list : (list?.list || [])).filter((c: any) => Number(c.status) === 1);
      this.setData({ coupons: usable });
    } catch { this.setData({ coupons: [] }); }
  },
  onTogglePoints() {
    this.setData({ usePoints: this.data.usePoints ? 0 : 1 });
    this.recalc();
  },
  onPickCoupon(e: any) {
    const id = Number(e.currentTarget.dataset.id);
    this.setData({ couponId: this.data.couponId === id ? 0 : id });
    this.recalc();
  },

  async loadPreview(): Promise<boolean> {
    if (this.data.serveType === 3 && !this.data.addressId) {
      this.computeLocalTotal();
      return false;
    }
    try {
      const data: any = await api.previewOrder(this.buildPayload());
      const patch: any = { ...data };
      delete patch.items;
      this.setData(patch);
      return true;
    } catch (e: any) {
      wx.showToast({ title: e?.message || '获取价格失败，请重试', icon: 'none' });
      return false;
    }
  },

  onPickAddress(e: any) {
    this.setData({ addressId: Number(e.currentTarget.dataset.id) });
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
    this.setData({ items, isMixed });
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
    if (this.data.serveType !== 3) return;
    const comingBack = !!wx.getStorageSync('checkout:addressId');
    if (comingBack || !(this.data.addresses || []).length) this.loadAddresses();
  },

  onAddAddress() {
    wx.navigateTo({ url: '/pages/address/address?pick=1' });
  },

  async onSubmit() {
    if (this.data.submitting) return;
    if (this.data.groupEstimateMessage) {
      wx.showToast({ title: this.data.groupEstimateMessage, icon: 'none' });
      return;
    }
    if (!wx.getStorageSync('token')) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      setTimeout(() => wx.switchTab({ url: '/pages/profile/profile' }), 400);
      return;
    }
    if (this.data.serveType === 3 && !this.data.addressId) {
      wx.showToast({ title: '配送上门需要先选收货地址', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    // 每次提交意图一把 key：重试复用，防网络重试/双击重复建单（后端幂等兑底）
    const idemKey = newIdemKey();
    let createdOrderId = 0;
    let createdGroupId = 0;
    try {
      await askSubscribe();
      if (this.data.isMixed) {
        const group: any = await api.createOrderGroup(this.buildPayload(), idemKey);
        createdGroupId = group.groupId;
        if (this.fromCart) clearCart(this.shopId, (this.serveMode || 'pickup') as CartMode);
        if ((group.finalAmount || 0) <= 0) {
          this.leavePay('/pages/order/list');
          return;
        }
        const pay: any = await api.payOrderGroup(group.groupId);
        this.wxPay(pay.payParams, '/pages/order/list', '/pages/order/list');
        return;
      }
      const order: any = await api.createOrder(this.buildPayload(), idemKey);
      createdOrderId = order.orderId;
      if (this.fromCart) clearCart(this.shopId, (this.serveMode || 'pickup') as CartMode);
      const resultUrl = `/pages/order/result?id=${order.orderId}`;
      if ((order.finalAmount || 0) <= 0) {
        this.leavePay(resultUrl);
        return;
      }
      const pay: any = await api.payOrder(order.orderId);
      this.wxPay(pay.payParams, resultUrl, resultUrl);
    } catch (e: any) {
      const code = e?.code ?? e?.data?.code;
      if (code === 20002) {
        this.setData({ needPhone: true, submitting: false });
        wx.showModal({ title: '需先绑定手机号', content: '为保障订单与售后，首次下单需授权手机号。', confirmText: '去绑定' });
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
      wx.showToast({ title: e?.message || '下单失败，请重试', icon: 'none' });
    }
  },

  leavePay(url: string) {
    this.setData({ submitting: false });
    wx.redirectTo({ url, fail: () => wx.reLaunch({ url: '/pages/order/list' }) });
  },

  wxPay(p: any, okUrl: string, failUrl: string) {
    if (!p || !p.package) {
      wx.showToast({ title: '支付未拉起，请在订单里继续付', icon: 'none' });
      this.leavePay(failUrl);
      return;
    }
    wx.requestPayment({
      timeStamp: p.timeStamp,
      nonceStr: p.nonceStr,
      package: p.package,
      signType: p.signType || 'MD5',
      paySign: p.paySign,
      success: () => this.leavePay(okUrl),
      fail: () => {
        wx.showToast({ title: '支付未完成，可在订单里继续付', icon: 'none' });
        this.leavePay(failUrl);
      },
      complete: () => this.setData({ submitting: false }),
    });
  },
});
