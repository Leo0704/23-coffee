import { api } from '../../services/api';

Page({
  data: {
    items: [] as any[],
    totalAmount: 0,
    freightAmount: 0,
    discountAmount: 0,
    finalAmount: 0,
    pickupDate: '',
    deliveryType: 1,
    deliveryLabel: '到店自提',
    addresses: [] as any[],
    addressId: 0,
    coupons: [] as any[],
    couponId: 0,
    notes: '',
    submitting: false,
  },

  onLoad(options: any) {
    const items = JSON.parse(options.items || '[]');
    this.shopId = Number(options.shopId) || items[0]?.shopId || 1;
    this.setData({
      items,
      pickupDate: options.pickupDate,
      deliveryType: Number(options.deliveryType) || 1,
      deliveryLabel: options.deliveryType === '2' ? '配送上门' : '到店自提',
    });
    this.loadAddresses();
    this.loadCoupons();
    this.loadPreview();
  },

  shopId: 1,

  async loadAddresses() {
    try {
      const list = (await api.listAddresses()) as any[];
      const def = (list || []).find((a: any) => a.isDefault) || (list || [])[0];
      this.setData({ addresses: list || [], addressId: def?.id || 0 });
    } catch {}
  },

  // 只拉“可用”的券给下单页选，金额算成中文文案
  async loadCoupons() {
    try {
      const raw = (await api.getMyCoupons()) as any[];
      const yuan = (n: number) => (n / 100).toString();
      const coupons = (raw || [])
        .filter((c: any) => c.usable)
        .map((c: any) => {
          const isFree = c.type === 4; // 免单券：整单免单，无门槛
          return {
            id: c.id,
            thresholdCents: 0,
            disp: isFree ? '免单券 · 整单免单' : `¥${yuan(c.discountCents)} · ${c.thresholdCents ? '满' + yuan(c.thresholdCents) + '用' : '无门槛'}`,
          };
        });
      this.setData({ coupons });
    } catch {}
  },

  buildPayload() {
    return {
      shopId: this.shopId,
      items: this.data.items.map((it: any) => ({ productId: it.productId, specName: it.specName, qty: it.qty, customOptions: it.customOptions })),
      pickupDate: this.data.pickupDate,
      deliveryType: this.data.deliveryType,
      addressId: this.data.deliveryType === 2 && this.data.addressId ? this.data.addressId : undefined,
      couponId: this.data.couponId || undefined,
      notes: this.data.notes || undefined,
    };
  },

  async loadPreview() {
    try {
      const data: any = await api.previewOrder(this.buildPayload());
      this.setData({ ...data });
    } catch (e) {}
  },

  onPickDelivery(e: any) {
    const type = Number(e.currentTarget.dataset.type);
    this.setData({ deliveryType: type, deliveryLabel: type === 2 ? '配送上门' : '到店自提' });
    this.loadPreview();
  },

  onPickAddress(e: any) {
    this.setData({ addressId: Number(e.currentTarget.dataset.id) });
    this.loadPreview();
  },

  onPickCoupon(e: any) {
    const id = Number(e.currentTarget.dataset.id);
    const min = Number(e.currentTarget.dataset.min) || 0;
    if (id && min > this.data.totalAmount) {
      wx.showToast({ title: '还差一点才能用这张券', icon: 'none' });
      return;
    }
    // 再点已选中的券 = 取消使用
    this.setData({ couponId: this.data.couponId === id ? 0 : id });
    this.loadPreview();
  },

  onNotesInput(e: any) {
    this.setData({ notes: e.detail.value });
  },

  onAddAddress() {
    wx.navigateTo({ url: '/pages/address/address' });
  },

  async onSubmit() {
    if (this.data.submitting) return;
    if (this.data.deliveryType === 2 && !this.data.addressId) {
      wx.showToast({ title: '配送上门需要先选收货地址', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    try {
      const order: any = await api.createOrder(this.buildPayload());
      wx.redirectTo({ url: `/pages/order/result?id=${order.orderId}` });
    } catch {
      this.setData({ submitting: false });
    }
  },
});
