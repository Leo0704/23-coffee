import { api } from '../../services/api';

const emptyForm = {
  id: 0,
  receiver: '',
  phone: '',
  province: '',
  city: '',
  district: '',
  detail: '',
  tag: '',
  isDefault: 0,
  longitude: 0,
  latitude: 0,
};

Page({
  data: {
    list: [] as any[],
    showForm: false,
    form: { ...emptyForm },
  },

  onShow() {
    this.load();
  },

  async load() {
    try {
      const list = await api.listAddresses();
      this.setData({ list: (list as any[]) || [] });
    } catch {}
  },

  onAdd() {
    this.setData({ showForm: true, form: { ...emptyForm } });
  },

  onEdit(e: any) {
    const item = e.currentTarget.dataset.item;
    this.setData({
      showForm: true,
      form: {
        id: item.id,
        receiver: item.receiver,
        phone: item.phone,
        province: item.province,
        city: item.city,
        district: item.district,
        detail: item.detail,
        tag: item.tag || '',
        isDefault: item.isDefault,
        longitude: Number(item.longitude) || 0,
        latitude: Number(item.latitude) || 0,
      },
    });
  },

  onInput(e: any) {
    const field = e.currentTarget.dataset.field;
    this.setData({ form: { ...this.data.form, [field]: e.detail.value } });
  },

  onToggleDefault() {
    this.setData({ form: { ...this.data.form, isDefault: this.data.form.isDefault ? 0 : 1 } });
  },

  // 地图选点：选中的坐标和地址自动回填表单（配送上门需要经纬度才能算运费和配送范围）
  onPickMap() {
    wx.chooseLocation({
      success: (res: any) => {
        const addr: string = res.address || '';
        // 尽量从返回的完整地址里提取省份（直辖市取前三字），其余留空由用户确认
        let province = this.data.form.province;
        const pIdx = addr.indexOf('省');
        if (pIdx > 0) province = addr.slice(0, pIdx + 1);
        else if (/^(北京市|上海市|天津市|重庆市)/.test(addr)) province = addr.slice(0, 3);
        this.setData({
          form: {
            ...this.data.form,
            latitude: res.latitude,
            longitude: res.longitude,
            province,
            detail: addr || this.data.form.detail,
          },
        });
      },
      fail: () => {
        wx.showToast({ title: '未选择位置', icon: 'none' });
      },
    });
  },

  onCancel() {
    this.setData({ showForm: false });
  },

  async onSave() {
    const f = this.data.form;
    if (!f.receiver || !f.phone || !f.detail) {
      wx.showToast({ title: '收货人、电话、详细地址必填', icon: 'none' });
      return;
    }
    const payload: any = {
      receiver: f.receiver,
      phone: f.phone,
      province: f.province || '',
      city: f.city || '',
      district: f.district || '',
      detail: f.detail,
      tag: f.tag || undefined,
      isDefault: f.isDefault,
      longitude: f.longitude || undefined,
      latitude: f.latitude || undefined,
    };
    try {
      if (f.id) await api.updateAddress(f.id, payload);
      else await api.addAddress(payload);
      this.setData({ showForm: false });
      this.load();
    } catch {}
  },

  onDelete(e: any) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除地址',
      content: '确定删除这条地址吗？',
      success: async (res: any) => {
        if (res.confirm) {
          await api.delAddress(id);
          this.load();
        }
      },
    });
  },
});
