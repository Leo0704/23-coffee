import { api } from '../../services/api';

const TYPE_TEXT: Record<number, string> = { 1: '满减券', 2: '折扣券', 3: '兑换券', 4: '现金券' };
const REASON_TEXT: Record<string, string> = {
  'earn-order': '消费获得',
  occupy: '下单抵现冻结',
  'occupy-release': '冻结返还',
  'redeem-deduct': '积分抵现',
  'refund-revoke': '退款扣回',
  'refund-restore-redeem': '退款返还',
  exchange: '兑换消耗',
  manual: '手动调整',
  checkin: '签到奖励',
  expire: '过期清零',
};

Page({
  data: {
    isLogin: false,
    loading: true,
    member: null as any,
    account: null as any,
    levels: [] as any[],
    coupons: [] as any[],
    logs: [] as any[],
    tab: 'asset', // asset / coupons / logs
    birthday: '',
  },

  onShow() {
    const token = wx.getStorageSync('token');
    this.setData({ isLogin: !!token });
    if (token) this.loadAll();
    else this.setData({ loading: false });
  },

  async loadAll() {
    try {
      const [me, levels]: any[] = await Promise.all([
        api.memberMe(),
        api.memberLevels().catch(() => []),
      ]);
      const growth = me.growthValue || 0;
      const need = me.nextLevel ? (me.nextLevel.need || 0) : 0;
      const levelsDecor = (levels || []).map((l: any) => ({
        ...l,
        thresholdYuan: Math.floor((l.threshold || 0) / 100),
        _typeText: l.discountRate < 100 ? `${l.discountRate / 10} 折` : '无折扣',
        _isCurrent: !!(me.level && me.level.id === l.id),
      }));
      const bday = me.birthday ? String(me.birthday).slice(0, 10) : '';
      this.setData({
        loading: false,
        birthday: bday,
        member: {
          isMember: me.member,
          points: me.points || 0,
          pointsOccupied: me.pointsOccupied || 0,
          growthYuan: Math.floor(growth / 100),
          totalSpentYuan: ((me.totalSpent || 0) / 100).toFixed(0),
          level: me.level,
          nextLevel: me.nextLevel,
          nextNeedYuan: (need / 100).toFixed(0),
          progress: me.nextLevel && (growth + need) > 0
            ? Math.min(100, Math.floor((growth / (growth + need)) * 100))
            : 100,
        },
        levels: levelsDecor,
      });
      this.loadCoupons();
      this.loadLogs();
    } catch (e: any) {
      this.setData({ loading: false });
      wx.showToast({ title: e?.message || '加载失败', icon: 'none' });
    }
  },

  async loadCoupons() {
    try {
      const list: any[] = await api.memberCoupons();
      this.setData({
        coupons: (Array.isArray(list) ? list : []).map((c: any) => {
          const t = c.template || {};
          const th = Math.floor((t.threshold || 0) / 100);
          return {
            ...c,
            _name: t.name || '优惠券',
            _typeText: TYPE_TEXT[t.type] || '券',
            _valueText: this.couponValueText(t),
            _condText: th > 0 ? `满 ${th} 元可用` : '无门槛',
            _expireText: c.expireAt ? String(c.expireAt).slice(0, 10) : '',
          };
        }),
      });
    } catch {}
  },

  couponValueText(t: any): string {
    if (!t) return '';
    if (t.type === 1 || t.type === 4) return `¥${((t.value || 0) / 100).toFixed(0)}`;
    if (t.type === 2) return `${(t.value || 100) / 10} 折`;
    return '兑换';
  },

  async loadLogs() {
    try {
      const res: any = await api.memberPointLogs(1);
      this.setData({
        logs: (res?.list || []).map((l: any) => ({
          ...l,
          _reasonText: REASON_TEXT[l.reason] || l.reason,
          _amount: (l.changeAmount > 0 ? '+' : '') + l.changeAmount,
          _date: String(l.createdAt || '').replace('T', ' ').slice(0, 16),
        })),
      });
    } catch {}
  },

  onTab(e: any) {
    this.setData({ tab: e.currentTarget.dataset.tab || 'asset' });
  },

  onBirthdayChange(e: any) {
    const birthday = e.detail.value;
    this.setData({ birthday });
    api.updateBirthday(birthday)
      .then(() => wx.showToast({ title: '生日已保存', icon: 'success' }))
      .catch((err: any) => wx.showToast({ title: err?.message || '保存失败', icon: 'none' }));
  },

  goPoints() { wx.showToast({ title: '积分明细在本页「明细」', icon: 'none' }); },
  onLogin() {
    wx.switchTab({ url: '/pages/profile/profile' });
  },
});
