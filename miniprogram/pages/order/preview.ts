import { api } from '../../services/api';
import { ERR } from '../../utils/error-code';
import { askSubscribe, prefetchSubscribeTemplates } from '../../utils/subscribe';
import { clearCart, CartMode, getCheckoutDraft, saveCart, startCheckout, setCheckoutDraft } from '../../utils/cart';
import { wxPay } from '../../utils/pay';
import { logWarn } from '../../utils/log';
import { newIdemKey } from '../../utils/idempotency';
import { getDineTable } from '../../utils/dine-table';
import { track } from '../../utils/track';

/** 要拆单：预约+现做，或各件取餐日/时段不一致 */
function needSplit(items: any[]): boolean {
  if (!items || items.length < 2) return false;
  // 拆单只看交付时是否一致（日期/时段不同即拆）；不再按商品「预约类」拆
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
    tableNo: 0,   // 扫桌码带入的桌号（0 = 没扫码）
    addresses: [] as any[],
    addressId: 0,
    balance: 0,
    canPayByBalance: false,
    // 会员权益（后端试算返回）：免费杯数量与封顶、每杯立减、本单各项抵扣
    isMember: false,
    memberThresholdCents: 10000,
    freeCups: 0,
    freeCupCapCents: 0,
    orderOffCents: 0,
    freeCupDiscountCents: 0,
    orderOffAppliedCents: 0,
    memberOffCups: 0, // 参与每杯立减的杯数（后端试算返回）
    memberWouldSaveCents: 0, // 非会员：入会后本单能省多少（立减 + 入会首杯，后端试算）
    newcomerLottery: false, // 本单付款后送新人抽奖
    submitting: false,
    // 价格是否已由后端算过：false 时禁止提交，避免顾客在「合计 ¥0」的页面上付款
    pricingReady: false,
    pricingError: false,
    needPhone: false, // 会员=手机号：未绑号不能下单，先引导一键绑定
    bindingPhone: false,
    isMixed: false, // 混合单（多交付日）→ 走后端 group 拆单一次付
  },

  onLoad(options: any) {
    // 预取订阅模板 ID：askSubscribe 必须在点击的同步栈里调 wx.requestSubscribeMessage，
    // 模板 ID 得提前拿到（详见 utils/subscribe.ts）
    prefetchSubscribeTemplates();
    track('checkout_view');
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
    const serveMode = draft?.serveMode || options.serveMode || options.mode || (deliveryType === 2 ? 'delivery' : 'dine');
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
          freeCupEligible: Number(it.freeCupEligible) === 1 ? 1 : 0,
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
      // 堂食才显示桌号；没扫码时为 0，页面不显示桌号卡
      tableNo: serveType === 1 ? getDineTable(this.shopId) : 0,
      isMixed,
    });
    // 混合单：金额由后端按拆单结果算，跳过整单 preview（preview 只支持单交付日）
    if (isMixed) {
      this.loadAddresses();
      this.loadMember();
      this.checkPhone();
      this.computeLocalTotal();
    } else {
      this.loadMember();
      this.checkPhone();
      if (serveType === 3) {
        // 外卖必须带地址才能算运费；地址拉回后由 loadAddresses 触发试算（混合单走 group preview）
        this.loadAddresses();
      } else {
        this.loadAddresses();
        this.loadPreview();
      }
    }
  },

  // 混合单本地粗算金额（最终以后端 group 返回为准）：商品小计；余额支付是否可用走保守口径，避免误导
  async computeLocalTotal() {
    const items = this.data.items || [];
    const totalAmount = (items as any[]).reduce((s: number, it: any) => s + Number(it.subtotal || 0), 0);
    // 先给本地粗算（纯商品额），保证页面立刻有数字
    this.setData({
      totalAmount, freightAmount: 0, discountAmount: 0, finalAmount: totalAmount,
      canPayByBalance: this.canTrustBalance(totalAmount),
      // 本地粗算不是可成交价：必须等 group preview 回来才放开提交
      pricingReady: false,
    });
    if (!this.data.isMixed) return;
    const seq = ((this as any)._previewSeq = (((this as any)._previewSeq || 0) + 1));
    // 混合单的运费与券优惠由后端按拆单结果算。不试算的话：外卖单页面少显示运费（实付比显示的多）、
    // 用券时也看不到优惠行 —— 顾客在付款前无法核对金额。用已有的 /orders/group/preview 拿真实数字，
    // 失败（含后端拒绝该券）时保留本地粗算并留日志。
    try {
      const q: any = await api.previewOrderGroup(this.buildPayload());
      if (seq !== (this as any)._previewSeq) return; // 已有更新一次试算在途：旧响应别盖新价格
      if (q && q.ok !== false) {
        const final = Number(q.finalAmount ?? totalAmount);
        this.setData({
          totalAmount: Number(q.totalAmount ?? totalAmount),
          freightAmount: Number(q.freightAmount || 0),
          discountAmount: Number(q.discountAmount || 0),
          finalAmount: final,
          // 组级优惠明细：后端已按各子单汇总，页面据此显示“免费杯/会员立减”行
          freeCupCount: Number(q.freeCupCount || 0),
          freeCupDiscountCents: Number(q.freeCupDiscountCents || 0),
          orderOffAppliedCents: Number(q.orderOffAppliedCents || 0),
          memberOffCups: Number(q.memberOffCups || 0),
          isMember: !!q.isMember,
          freeCupsAvailable: Number(q.freeCupsAvailable || 0),
          memberWouldSaveCents: Number(q.memberWouldSaveCents || 0),
          canPayByBalance: this.canTrustBalance(final),
          pricingReady: true,
          pricingError: false,
        });
      } else {
        // 后端明确拒绝（如优惠不能用）→ 不能用本地粗算价提交
        this.setData({ pricingError: true });
        if (q?.message) logWarn('checkout', `组合单试算未通过：${q.message}`);
      }
    } catch (e) {
      if (seq !== (this as any)._previewSeq) return;
      this.setData({ pricingError: true });
      logWarn('checkout', '组合单试算失败，暂用本地粗算', e);
    }
  },

  // 余额支付可用性（保守）：混合单若含配送/运费未定（serveType=3），不预先承诺余额支付，实付以提交后后端结算为准。
  // 会员立减/免杯已经算进 finalAmount，支付环节不再打折。
  canTrustBalance(amount: number, balance = this.data.balance): boolean {
    const a = Number(amount) || 0;
    if (a <= 0) return false;
    if (this.data.isMixed && this.data.serveType === 3) return false;
    return Number(balance) >= a;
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
        this.recalc();
      })
      .catch(() => wx.showToast({ title: '绑定失败，请重试', icon: 'none' }))
      .finally(() => this.setData({ bindingPhone: false }));
  },

  async loadMember() {
    try {
      const m: any = await api.getMember();
      const balance = m.balance || 0;
      const amount = this.data.finalAmount || 0;
      this.setData({
        balance,
        isMember: !!m.isMember,
        memberThresholdCents: m.memberThresholdCents || 10000,
        freeCups: m.freeCups || 0,
        freeCupCapCents: m.freeCupCapCents || 0,
        orderOffCents: m.orderOffCents || 0,
        newcomerLottery: !!m.newcomerLotteryEligible,
        canPayByBalance: this.canTrustBalance(amount, balance),
      });
      if (!m.isMember && !this._ctaTracked) {
        this._ctaTracked = true;
        track('member_cta_view', { from: 'checkout' });
      }
    } catch (e) { logWarn('checkout', '余额加载失败', e); }
  },

  shopId: 1,
  _ctaTracked: false,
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
      if (this.data.serveType === 3 && addressId && (prefer || changed || !this.data.finalAmount)) this.recalc();
    } catch (e) { logWarn('checkout', '地址列表加载失败', e); }
  },

  buildPayload() {
    return {
      shopId: this.shopId,
      items: this.data.items.map((it: any) => ({
        productId: Number(it.productId),
        specName: it.specName || undefined,
        qty: Math.max(1, Number(it.qty) || 1),
        customOptions: it.customOptions,
        // 冰热/豆子结构化透传（豆子影响单价；冰热落订单项供制单看），不靠解析备注文字
        temp: Number(it.temp) || 0,
        bean: Number(it.bean) || 0,
        pickupDate: it._pickupDate || undefined,
        pickupTimeStart: it._pickupStart || undefined,
        pickupTimeEnd: it._pickupEnd || undefined,
        freeCup: it.freeCup === true ? true : undefined,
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
    };
  },

  // 金额重算：混合单无后端 preview，本地算小计；普通单走后端 preview（失败返回 false）
  recalc() {
    if (this.data.isMixed) this.computeLocalTotal();
    else this.loadPreview();
  },

  async loadPreview(): Promise<boolean> {
    // 序号守卫：慢网下连点数量/换地址时，旧响应后到会盖掉新运费与金额（与 order/list 同手法）；过期响应直接作废
    const seq = ((this as any)._previewSeq = (((this as any)._previewSeq || 0) + 1));
    // 重新试算期间先关闸：避免用户拿上一版价格提交
    this.setData({ pricingReady: false, pricingError: false });
    if (this.data.serveType === 3 && !this.data.addressId) {
      this.computeLocalTotal();
      this.setData({ pricingReady: false, pricingError: false });
      return false;
    }
    try {
      const data: any = await api.previewOrder(this.buildPayload());
      if (seq !== (this as any)._previewSeq) return false;
      const amount = data.finalAmount || 0;
      const patch: any = { ...data, canPayByBalance: this.canTrustBalance(amount), pricingReady: true, pricingError: false };
      delete patch.items;
      this.setData(patch);
      return true;
    } catch (e: any) {
      if (seq !== (this as any)._previewSeq) return false;
      this.setData({ pricingReady: false, pricingError: true });
      wx.showToast({ title: e?.message || '获取价格失败，请重试', icon: 'none' });
      // 免费杯被拒（会员状态变化/杯已用完）：清掉标记后重算，不残留看着已选却提交失败的杯
      if (typeof e?.message === 'string' && e.message.includes('免费')) {
        this.setData({ items: (this.data.items || []).map((x: any) => ({ ...x, freeCup: false })) });
      }
      return false;
    }
  },

  onPickAddress(e: any) {
    this.setData({ addressId: Number(e.currentTarget.dataset.id) });
    this.recalc();
  },

  // 免费杯：点商品行的小开关，一单一杯一行；数量不能超过账户里可用的杯数
  onToggleFreeCup(e: any) {
    const idx = Number(e.currentTarget.dataset.idx);
    const items = (this.data.items || []).slice();
    const it = items[idx];
    if (!it) return;
    if (!this.data.isMember) {
      wx.showToast({ title: '先充值成为会员，再用免费杯', icon: 'none' });
      return;
    }
    if (Number(it.freeCupEligible) !== 1) {
      wx.showToast({ title: '这款不能用免费名额', icon: 'none' });
      return;
    }
    if (!it.freeCup) {
      const used = items.filter((x: any) => x.freeCup).length;
      if (used >= (this.data.freeCups || 0)) {
        wx.showToast({ title: '免费名额用完了', icon: 'none' });
        return;
      }
    }
    items[idx] = { ...it, freeCup: !it.freeCup };
    this.setData({ items });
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
      temp: Number(it.temp) || 0,
      bean: Number(it.bean) || 0,
      beanName: it.beanName || '',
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

  onGoRecharge(e?: any) {
    if (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.cta) {
      track('member_cta_click', { from: 'checkout', save: this.data.memberWouldSaveCents || 0 });
    }
    wx.setStorageSync('member:pendingRecharge', '1'); wx.switchTab({ url: '/pages/member/member' });
  },

  onAddAddress() {
    wx.navigateTo({ url: '/pages/address/address?pick=1' });
  },

  // 余额支付前先确认：以前点一下「余额支付」就直接扣，和订单结果页的二次确认不一致
  confirmBalancePay(amount: number): Promise<boolean> {
    const yuan = ((Number(amount) || 0) / 100).toFixed(2);
    return new Promise((resolve) => {
      wx.showModal({
        title: '余额支付',
        content: `本单将使用账户余额支付 ¥${yuan}，确认支付？`,
        confirmText: '确认支付',
        success: (r) => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
  },

  async onSubmit() {
    if (this.data.submitting) return;
    if (!wx.getStorageSync('token')) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      setTimeout(() => wx.navigateTo({ url: '/pages/profile/profile' }), 400);
      return;
    }
    if (this.data.serveType === 3 && !this.data.addressId) {
      wx.showToast({ title: '配送上门需要先选收货地址', icon: 'none' });
      return;
    }
    // 堂食但没桌号（自己从首页进堂食、没扫桌码）：不阻断、不提示——店主可以现场问一句。
    // 未绑手机号先拦：按钮虽然显示「请先绑定」，但它是 view + bindtap，不能靠样式禁用
    if (this.data.needPhone) {
      wx.showToast({ title: '请先绑定手机号', icon: 'none' });
      return;
    }
    // 价格没算出来不许提交：否则页面还停在「合计 ¥0」，顾客却付了真实金额
    if (!this.data.pricingReady) {
      if (this.data.pricingError) {
        wx.showToast({ title: '价格加载失败，正在重试', icon: 'none' });
        this.recalc();
      } else {
        wx.showToast({ title: '正在计算价格，请稍候', icon: 'none' });
      }
      return;
    }
    // 订阅授权必须在点击的同步栈里发起（微信限制）：不能等余额确认之后再调
    const subscribe = askSubscribe();
    // 余额支付是动钱的操作：先确认再建单；取消时停在原页，不会留一张待付款单
    const useBalance = this.data.canPayByBalance;
    if (useBalance && !(await this.confirmBalancePay(this.data.finalAmount))) return;
    this.setData({ submitting: true });
    let createdOrderId = 0;
    let createdGroupId = 0;
    try {
      await subscribe;
      if (this.data.isMixed) {
        const group: any = await api.createOrderGroup(this.buildPayload(), this.idemForCreate());
        this.idemKey = ''; // 建单已成功 → 下次提交是新的意图，换一把 key
        createdGroupId = group.groupId;
        if (this.fromCart) clearCart(this.shopId, (this.serveMode || 'pickup') as CartMode);
        const groupDue = Number(group.finalAmount) || 0;
        if (groupDue <= 0) {
          this.leavePay('/pages/order/list');
          return;
        }
        // 金额以服务端为准：提交前确认过余额，这里再比一次；不够就自动回落微信支付，不让单卡住
        if (useBalance && this.data.balance >= groupDue) {
          await api.payOrderGroupWithBalance(group.groupId);
          wx.showToast({ title: '余额支付成功', icon: 'success' });
          track('pay_success', { groupId: group.groupId, amount: groupDue });
          this.leavePay('/pages/order/list');
          return;
        }
        if (useBalance) wx.showToast({ title: '余额不足，改用微信支付', icon: 'none' });
        const pay: any = await api.payOrderGroup(group.groupId);
        this.payThenLeave(pay.payParams, '/pages/order/list', '/pages/order/list', () => track('pay_success', { groupId: group.groupId, amount: groupDue }));
        return;
      }
      const order: any = await api.createOrder(this.buildPayload(), this.idemForCreate());
      this.idemKey = ''; // 建单已成功 → 下次提交是新的意图，换一把 key
      createdOrderId = order.orderId;
      if (this.fromCart) clearCart(this.shopId, (this.serveMode || 'pickup') as CartMode);
      const resultUrl = `/pages/order/result?id=${order.orderId}`;
      const due = Number(order.finalAmount) || 0;
      if (due <= 0) {
        this.leavePay(resultUrl);
        return;
      }
      if (useBalance && this.data.balance >= due) {
        await api.payOrderWithBalance(order.orderId);
        this.leavePay(resultUrl);
        return;
      }
      if (useBalance) wx.showToast({ title: '余额不足，改用微信支付', icon: 'none' });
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
      // 免费杯被后端拒绝（被别人用掉/会员状态变化）：清掉本单所有免费杯标记后重算，避免一直提交失败
      if (typeof e?.message === 'string' && e.message.includes('免费')) {
        this.setData({ items: (this.data.items || []).map((x: any) => ({ ...x, freeCup: false })) });
        this.recalc();
      }
      wx.showToast({ title: e?.message || '下单失败，请重试', icon: 'none' });
    }
  },

  leavePay(url: string) {
    this.setData({ submitting: false });
    wx.redirectTo({ url, fail: () => wx.reLaunch({ url: '/pages/order/list' }) });
  },

  // 下单后调起支付。订单此时已创建，无论支付结果如何都跳走（留在结算页没有意义）。
  payThenLeave(p: any, okUrl: string, failUrl: string, onPaid?: () => void) {
    const started = wxPay(p, {
      onSuccess: () => {
        if (onPaid) onPaid();
        this.leavePay(okUrl);
      },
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
