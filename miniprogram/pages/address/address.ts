import { api, isAuthError } from '../../services/api';
import { newIdemKey } from '../../utils/idempotency';
import { maskPhone } from '../../utils/format';
import { ensurePrivacyAuthorized, privacyErrorToast } from '../../utils/privacy';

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
  // 地图选点结果（界面展示用）
  pickedName: '',
  pickedAddress: '',
  door: '',
};

/** 从完整地址里拆省市区，后端字段还要存，用户不用手填 */
function parseRegion(addr: string) {
  let rest = (addr || '').trim();
  let province = '';
  let city = '';
  let district = '';

  const mProv = rest.match(/^(.*?(?:省|自治区|特别行政区)|北京市|上海市|天津市|重庆市)/);
  if (mProv) {
    province = mProv[1];
    rest = rest.slice(province.length);
  }

  const mCity = rest.match(/^(.*?[市州盟])/);
  if (mCity) {
    city = mCity[1];
    rest = rest.slice(city.length);
  } else if (/^(北京|上海|天津|重庆)/.test(province)) {
    city = province;
  }

  const mDist = rest.match(/^(.*?[区县市旗])/);
  if (mDist) {
    district = mDist[1];
    rest = rest.slice(district.length);
  }

  return { province, city, district, rest };
}

function buildDetail(pickedAddress: string, pickedName: string, door: string) {
  const parts: string[] = [];
  if (pickedAddress) parts.push(pickedAddress);
  if (pickedName && !pickedAddress.includes(pickedName)) parts.push(pickedName);
  if (door) parts.push(door.trim());
  return parts.join(' ');
}

Page({
  data: {
    list: [] as any[],
    showForm: false,
    pick: false,
    loadError: false,
    needLogin: false,
    form: { ...emptyForm },
  },

  onLoad(options: any) {
    this.setData({ pick: options && options.pick === '1' });
    if (options && options.pick === '1') wx.setNavigationBarTitle({ title: '选择收货地址' });
  },

  onShow() {
    this.load();
  },

  async load() {
    try {
      const list = await api.listAddresses();
      // 列表手机号脱敏（完整号仅在编辑表单回显/结算时使用）
      const rows = (list as any[]) || [];
      this.setData({
        list: rows.map((r) => ({ ...r, _maskedPhone: maskPhone(r.phone) })),
        loadError: false,
        needLogin: false,
      });
    } catch (err: any) {
      // 未登录（后端认证类错误码）不是网络故障：给「去登录」，别报「加载失败」
      const needLogin = isAuthError(err && err.code);
      // 失败 ≠ 没地址：区分开，避免断网时误显示“还没有收货地址”
      this.setData({ loadError: !needLogin, needLogin });
    }
  },

  // 未登录时去登录：入口在「我的」tab（与订单列表一致）
  goLogin() {
    wx.navigateTo({ url: '/pages/profile/profile' });
  },

  onAdd() {
    this.setData({ showForm: true, form: { ...emptyForm } });
  },

  onTapAddr(e: any) {
    if (this.data.pick && !this.data.showForm) {
      const item = e.currentTarget.dataset.item;
      const id = Number(item && item.id);
      if (id) wx.setStorageSync('checkout:addressId', id);
      wx.navigateBack();
      return;
    }
    this.onEdit(e);
  },

  onEdit(e: any) {
    const item = e.currentTarget.dataset.item;
    const detail = item.detail || '';
    const composed = `${item.province || ''}${item.city || ''}${item.district || ''}`;
    // 旧数据有的把完整地址塞进 detail，避免再拼一次省市区
    const pickedAddress =
      (detail && composed && detail.indexOf(item.province) === 0)
        ? detail
        : `${composed}${detail}`;
    this.setData({
      showForm: true,
      form: {
        id: item.id,
        receiver: item.receiver,
        phone: item.phone,
        province: item.province || '',
        city: item.city || '',
        district: item.district || '',
        detail,
        tag: item.tag || '',
        isDefault: item.isDefault,
        longitude: Number(item.longitude) || 0,
        latitude: Number(item.latitude) || 0,
        pickedName: '',
        pickedAddress: pickedAddress || detail,
        door: '',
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

  // 先定位到当前位置，再打开选点地图（中心落在你附近，准很多）
  // getLocation / chooseLocation 均属微信隐私接口：用户未同意《用户隐私保护指引》时
  // 会直接失败（errno 112/103/104），故调用前先确保已授权。
  async onPickMap() {
    const authorized = await ensurePrivacyAuthorized();
    if (!authorized) {
      wx.showToast({ title: '需同意隐私协议才能使用定位', icon: 'none' });
      return;
    }
    wx.getLocation({
      type: 'gcj02',
      isHighAccuracy: true,
      highAccuracyExpireTime: 4000,
      success: (loc: any) => {
        this.openChooseLocation(loc.latitude, loc.longitude);
      },
      fail: (err: any) => {
        // 隐私协议类错误不能当「定位权限」去引导：设置页里没有可开的东西
        const privacyTip = privacyErrorToast(err);
        if (privacyTip) {
          wx.showToast({ title: privacyTip, icon: 'none' });
          return;
        }
        wx.getSetting({
          success: (s: any) => {
            if (s.authSetting && s.authSetting['scope.userLocation'] === false) {
              wx.showModal({
                title: '需要定位权限',
                content: '打开定位后，地图会从你附近开始选点，地址更准',
                confirmText: '去开启',
                success: (r: any) => {
                  if (r.confirm) wx.openSetting({});
                },
              });
              return;
            }
            // 临时失败（信号差等）仍可打开选点，只是不居中
            this.openChooseLocation();
          },
          fail: () => this.openChooseLocation(),
        });
      },
    });
  },

  openChooseLocation(latitude?: number, longitude?: number) {
    const opts: any = {
      success: (res: any) => {
        const pickedAddress = (res.address || '').trim();
        const pickedName = (res.name || '').trim();
        const region = parseRegion(pickedAddress);
        this.setData({
          form: {
            ...this.data.form,
            latitude: res.latitude,
            longitude: res.longitude,
            province: region.province,
            city: region.city,
            district: region.district,
            pickedName,
            pickedAddress,
            detail: buildDetail(region.rest || pickedAddress, pickedName, this.data.form.door),
          },
        });
      },
      fail: (err: any) => {
        if (err && /cancel/i.test(String(err.errMsg || ''))) return;
        const privacyTip = privacyErrorToast(err);
        wx.showToast({ title: privacyTip || '未选择位置', icon: 'none' });
      },
    };
    if (latitude != null && longitude != null) {
      opts.latitude = latitude;
      opts.longitude = longitude;
    }
    wx.chooseLocation(opts);
  },

  onCancel() {
    this.setData({ showForm: false });
  },

  async onSave() {
    if ((this.data as any)._saving) return; // 提交锁防双击重复保存
    this.setData({ _saving: true });
    try {
      await this._doSave();
    } finally {
      this.setData({ _saving: false });
    }
  },

  async _doSave() {
    const f = this.data.form;
    if (!f.receiver || !f.phone) {
      wx.showToast({ title: '请填写收货人和手机号', icon: 'none' });
      return;
    }
    if (!/^1\d{10}$/.test(String(f.phone))) {
      wx.showToast({ title: '手机号格式不对', icon: 'none' });
      return;
    }
    if (!f.latitude || !f.longitude || !f.pickedAddress) {
      wx.showToast({ title: '请先地图选点', icon: 'none' });
      return;
    }

    const region = parseRegion(f.pickedAddress);
    // detail 只存「区」后面的街道 + 地点名 + 门牌，列表再拼省市区，避免重复
    const detail = buildDetail(region.rest || f.pickedAddress, f.pickedName, f.door);
    if (!detail) {
      wx.showToast({ title: '地址不完整，请重新选点', icon: 'none' });
      return;
    }

    const payload: any = {
      receiver: f.receiver,
      phone: f.phone,
      province: region.province || f.province || '',
      city: region.city || f.city || '',
      district: region.district || f.district || '',
      detail,
      tag: f.tag || undefined,
      isDefault: f.isDefault,
      longitude: f.longitude,
      latitude: f.latitude,
    };
    let id = f.id;
    if (f.id) await api.updateAddress(f.id, payload);
    else {
      const created: any = await api.addAddress(payload, newIdemKey());
      id = created && created.id;
    }
    this.setData({ showForm: false });
    if (this.data.pick && id) {
      wx.setStorageSync('checkout:addressId', Number(id));
      wx.navigateBack();
      return;
    }
    this.load();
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
