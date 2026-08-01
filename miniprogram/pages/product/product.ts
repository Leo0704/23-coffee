import { api } from '../../services/api';
import { formatDate } from '../../utils/format';

interface Product {
  id: number;
  name: string;
  subtitle?: string;
  mainImages: string[];
  basePrice: number;
  specConfig?: { name: string; desc?: string; price: number }[];
  allergens?: string[];
  customOptions?: any;
  calorieTotal?: number;
  weightGrams?: number;
  shop: { id: number; name: string; cover: string; fillingOptions?: string[] };
  availableDates: { date: string; remaining: number }[];
}

interface DayInfo {
  date: string;
  status: string;
  remaining: number;
  max: number;
}

Page({
  data: {
    product: null as Product | null,
    days: [] as DayInfo[],
    selectedDate: '',
    selectedDateLabel: '',
    selectedSpec: '',
    quantity: 1,
    totalText: '',
    fromText: '',
    hasSpec: false,
    fillingOptions: ['芒果', '葡萄', '蓝莓', '草莓', '树莓', '水蜜桃'],
    fillingLayer1: '',
    fillingLayer2: '',
    deliveryType: 1,
    message: '',
    showCalendar: false,
    warningAllergen: null as string | null,
    submitting: false,
  },

  onLoad(options: any) {
    this.productId = Number(options.id);
    this.shopId = Number(options.shopId || 1);
    this.loadData();
  },

  async loadData() {
    wx.showLoading({ title: '正在为你准备' });
    try {
      const product = (await api.getProduct(this.productId)) as Product;
      const month = formatDate(new Date()).slice(0, 7);
      const cap: any = await api.getShopCapacityMonth(product.shop.id, month);
      // 日历里的日期显示成“7月31日 / 周五”，比 2026-07-31 好读
      const days = (cap.days || []).map((d: any) => {
        const dt = new Date(d.date.replace(/-/g, '/'));
        const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dt.getDay()];
        return { ...d, _short: `${dt.getMonth() + 1}月${dt.getDate()}日`, _week: week };
      });
      const prices = (product.specConfig || []).map((s: any) => s.price);
      const minPrice = prices.length ? Math.min(...prices) : product.basePrice;
      // 夹层选项优先用店铺在管理端配置的列表，没配置时退回默认
      const fillings = product.shop?.fillingOptions?.length ? product.shop.fillingOptions : this.data.fillingOptions;
      this.setData({
        product,
        days,
        fillingOptions: fillings,
        hasSpec: prices.length > 0,
        fromText: (minPrice / 100).toFixed(2).replace(/\.00$/, ''),
        // 默认选中“当前尺寸”（价格等于原价那一档），没有则选第一个
        selectedSpec:
          product.specConfig?.find((s: any) => s.price === product.basePrice)?.name ||
          product.specConfig?.[0]?.name ||
          '',
      });
      this.updateTotal();
    } finally {
      wx.hideLoading();
    }
  },

  friendlyDate(dateStr: string) {
    const d = new Date(dateStr.replace(/-/g, '/'));
    const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
    return `${d.getMonth() + 1}月${d.getDate()}日 · ${week}`;
  },

  // 选中规格或数量变化后，同步底部按钮上的价格
  updateTotal() {
    const product = this.data.product;
    if (!product) return;
    const spec = (product.specConfig || []).find((s: any) => s.name === this.data.selectedSpec);
    const unitPrice = spec ? spec.price : product.basePrice;
    this.setData({ totalText: ((unitPrice * this.data.quantity) / 100).toFixed(2).replace(/\.00$/, '') });
  },

  productId: 0,
  shopId: 1,

  onSelectDate() {
    this.setData({ showCalendar: true });
  },

  onCloseCalendar() {
    this.setData({ showCalendar: false });
  },

  onPickDate(e: any) {
    const day: DayInfo = e.currentTarget.dataset.day;
    if (day.status !== 'available') {
      wx.showToast({ title: day.status === 'full' ? '当天接满啦' : day.status === 'closed' ? '烘焙师休息中' : '日期已过', icon: 'none' });
      return;
    }
    this.setData({ selectedDate: day.date, selectedDateLabel: this.friendlyDate(day.date), showCalendar: false });
  },

  onPickSpec(e: any) {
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

  onPickFilling(e: any) {
    const { layer, name } = e.currentTarget.dataset;
    this.setData(Number(layer) === 1 ? { fillingLayer1: name } : { fillingLayer2: name });
  },

  onPickDelivery(e: any) {
    this.setData({ deliveryType: Number(e.currentTarget.dataset.type) });
  },

  onMessageInput(e: any) {
    this.setData({ message: e.detail.value });
  },

  onContactShop() {
    const shop = (this.data.product as any).shop;
    if (shop?.contactPhone) {
      wx.makePhoneCall({ phoneNumber: shop.contactPhone });
    } else {
      wx.showToast({ title: '店主还没留电话', icon: 'none' });
    }
  },

  onBuyNow() {
    if (!this.data.selectedDate) {
      wx.showToast({ title: '请选个取货日期', icon: 'none' });
      return;
    }
    const product = this.data.product!;
    const spec = (product.specConfig || []).find((s: any) => s.name === this.data.selectedSpec);
    const unitPrice = spec ? spec.price : product.basePrice;
    const customOptions: any = { message: this.data.message };
    if (this.data.fillingLayer1 || this.data.fillingLayer2) {
      customOptions.fillings = { layer1: this.data.fillingLayer1, layer2: this.data.fillingLayer2 };
    }
    const items = [{
      productId: product.id,
      name: product.name,
      specName: this.data.selectedSpec,
      qty: this.data.quantity,
      unitPrice,
      subtotal: unitPrice * this.data.quantity,
      customOptions,
    }];
    const params: any = {
      shopId: product.shop.id,
      items: JSON.stringify(items),
      pickupDate: this.data.selectedDate,
      deliveryType: this.data.deliveryType,
    };
    const qs = Object.keys(params).map((k) => `${k}=${encodeURIComponent(params[k])}`).join('&');
    wx.navigateTo({ url: '/pages/order/preview?' + qs });
  },
});
