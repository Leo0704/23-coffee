import { api } from '../../services/api';
import { askSubscribe } from '../../utils/subscribe';
import { REDEEM_POINTS } from '../../config';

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
    deliveryLabel: '到店自提',
    addresses: [] as any[],
    addressId: 0,
    coupons: [] as any[],
    couponId: 0,
    usePoints: false,
    canUsePoints: false,
    myPoints: 0,
    notes: '',
    submitting: false,
  },

  onLoad(options: any) {
    let items: any[] = [];
    try {
      items = JSON.parse(options.items || '[]');
      if (!Array.isArray(items)) items = [];
    } catch {
      items = [];
    }
    if (!items.length) {
      wx.showToast({ title: '请先选择商品', icon: 'none' });
      setTimeout(() => {
        // navigateBack 失败（如扫码/分享直达无上一页）则退回菜单页
        wx.navigateBack({
          delta: 1,
          fail: () => wx.switchTab({ url: '/pages/menu/menu' }),
        });
      }, 600);
      return;
    }
    this.shopId = Number(options.shopId) || items[0]?.shopId || 1;
    const deliveryType = Number(options.deliveryType) || 1;
    // 能否积分兑换：完全看该商品的后端能力 redeemable（所属小分类配的），不再按“是不是咖啡”猜
    const canRedeem = Number(items[0]?.redeemable) === 1;
    const canUsePoints =
      deliveryType !== 2 &&
      items.length === 1 &&
      Number(items[0].qty) === 1 &&
      canRedeem;
    // 组装取餐时间展示文案（如“今天 14:00-15:00” / “9月8日 16:00-17:00”）
    const pickupDate = options.pickupDate || '';
    const pickupTimeStart = options.pickupTimeStart || '';
    const pickupTimeEnd = options.pickupTimeEnd || '';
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
      items,
      pickupDate,
      pickupTimeStart,
      pickupTimeEnd,
      pickupText,
      deliveryType,
      deliveryLabel: deliveryType === 2 ? '配送上门' : '到店自提',
      canUsePoints,
    });
    this.loadAddresses();
    this.loadCoupons();
    this.loadMemberPoints();
    this.loadPreview();
  },

  async loadMemberPoints() {
    try {
      const m: any = await api.getMember();
      this.setData({ myPoints: m.points || 0 });
    } catch {}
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
          let disp = '';
          if (c.type === 4) disp = '免单券 · 整单免单';
          else if (c.type === 5) disp = `${Math.round(Number(c.discountRate || 1) * 100)} 折券`;
          else disp = `¥${yuan(c.discountCents)} · ${c.thresholdCents ? '满' + yuan(c.thresholdCents) + '用' : '无门槛'}`;
          return {
            id: c.id,
            thresholdCents: c.thresholdCents || 0,
            disp,
          };
        });
      this.setData({ coupons });
    } catch {}
  },

  buildPayload() {
    return {
      shopId: this.shopId,
      items: this.data.items.map((it: any) => ({ productId: it.productId, specName: it.specName, qty: it.qty, customOptions: it.customOptions })),
      pickupDate: this.data.pickupDate || undefined,
      pickupTimeStart: this.data.pickupTimeStart || undefined,
      pickupTimeEnd: this.data.pickupTimeEnd || undefined,
      deliveryType: this.data.deliveryType,
      addressId: this.data.deliveryType === 2 && this.data.addressId ? this.data.addressId : undefined,
      couponId: this.data.usePoints ? undefined : (this.data.couponId || undefined),
      usePoints: this.data.usePoints || undefined,
      notes: this.data.notes || undefined,
    };
  },

  async loadPreview() {
    try {
      const data: any = await api.previewOrder(this.buildPayload());
      this.setData({ ...data });
    } catch (e) {
      // 预览失败明确提示，避免用户看到 0 元价直接提交
      wx.showToast({ title: '获取价格失败，请重试', icon: 'none' });
    }
  },

  onPickDelivery(e: any) {
    const type = Number(e.currentTarget.dataset.type);
    const items = this.data.items;
    // 积分兑换看后端能力 redeemable，不再按分类名猜
    const canRedeem = Number(items[0]?.redeemable) === 1;
    const canUsePoints =
      type !== 2 &&
      items.length === 1 &&
      Number(items[0].qty) === 1 &&
      canRedeem;
    this.setData({
      deliveryType: type,
      deliveryLabel: type === 2 ? '配送上门' : '到店自提',
      canUsePoints,
      usePoints: canUsePoints ? this.data.usePoints : false,
    });
    this.loadPreview();
  },

  onTogglePoints() {
    if (!this.data.canUsePoints) {
      wx.showToast({ title: '积分兑换仅限自提、一次一杯，且该商品要开着积分兑换', icon: 'none' });
      return;
    }
    if (this.data.myPoints < REDEEM_POINTS) {
      wx.showToast({ title: `积分不足，还差 ${REDEEM_POINTS - this.data.myPoints}`, icon: 'none' });
      return;
    }
    const usePoints = !this.data.usePoints;
    this.setData({ usePoints, couponId: usePoints ? 0 : this.data.couponId });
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
    // 再点已选中的券 = 取消使用；选券时关掉积分兑换
    this.setData({
      couponId: this.data.couponId === id ? 0 : id,
      usePoints: false,
    });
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
    if (!wx.getStorageSync('token')) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      setTimeout(() => wx.switchTab({ url: '/pages/profile/profile' }), 400);
      return;
    }
    if (this.data.deliveryType === 2 && !this.data.addressId) {
      wx.showToast({ title: '配送上门需要先选收货地址', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    try {
      await askSubscribe();
      const order: any = await api.createOrder(this.buildPayload());
      wx.redirectTo({ url: `/pages/order/result?id=${order.orderId}` });
    } catch {
      this.setData({ submitting: false });
    }
  },
});
