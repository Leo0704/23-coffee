import { api } from '../../services/api';

const app = getApp<IAppOption>();

Page({
  data: {
    pool: [] as any[], // {name, type, amountText, condText}
    chances: 0,
    enabled: false,
    closed: false, // 未登录
    loading: true,
    spinning: false,
    activeIndex: -1,
    result: null as any,
    showResult: false,
    isLogin: false,
    costType: 0,
    costPoints: 0,
    costTip: '',
    ruleLines: [] as string[],
  },

  onShow() {
    const token = wx.getStorageSync('token');
    this.setData({ isLogin: !!token });
    if (token) this.load();
    else {
      this.setData({ loading: false, closed: false, pool: [], chances: 0, enabled: false });
    }
  },

  onLogin() {
    wx.login({
      success: async (res: any) => {
        if (!res.code) return;
        try {
          const invite = wx.getStorageSync('pendingInvite') || undefined;
          const data: any = await api.wxLogin(res.code, invite);
          if (invite) wx.removeStorageSync('pendingInvite');
          app.setLogin(data.token, data.userInfo);
          this.setData({ isLogin: true });
          this.load();
          wx.showToast({ title: data.isNewUser ? '欢迎加入' : '欢迎回来' });
        } catch {
          wx.showToast({ title: '登录失败', icon: 'none' });
        }
      },
    });
  },

  async load() {
    this.setData({ loading: true });
    try {
      const d: any = await api.getLottery();
      const costType = d.drawCostType || 0;
      const costPoints = d.drawCostPoints || 0;
      const isFree = costType !== 1;
      const ruleLines = isFree
        ? [
            `免费抽奖机会，${costPoints ? '当前还有 ' + (d.chances || 0) + ' 次' : '下单或注册可获得次数'}`,
            '抽到的优惠券自动放进「我的优惠券」，积分秒到账',
          ]
        : [`每次消耗 ${costPoints} 积分`, '抽到的优惠券自动放进「我的优惠券」，积分秒到账'];
      this.setData({
        pool: d.pool || [],
        chances: d.chances || 0,
        enabled: !!d.enabled,
        costType,
        costPoints,
        costTip: isFree ? '' : `每次 ${costPoints} 积分`,
        ruleLines,
        closed: !d.enabled,
        loading: false,
      });
    } catch {
      this.setData({ loading: false, closed: false });
    }
  },

  onDraw() {
    if (this.data.spinning) return;
    if (!this.data.isLogin) {
      this.onLogin();
      return;
    }
    if (!this.data.enabled) {
      wx.showToast({ title: '活动暂未开始', icon: 'none' });
      return;
    }
    if (this.data.costType === 1) {
      // 花积分抽
    } else if (!this.data.chances) {
      wx.showToast({ title: '机会用完啦，去下个单吧', icon: 'none' });
      return;
    }
    this.setData({ spinning: true });
    api
      .drawLottery()
      .then((res: any) => {
        const name = res && res.name;
        // 按奖品名定位到转盘格子做落地动画
        const idx = (this.data.pool || []).findIndex((p: any) => p.name === name);
        const target = idx >= 0 ? idx : 0;
        this.spinTo(target, () => {
          const chances = this.data.costType === 1 ? this.data.chances : Math.max(0, this.data.chances - 1);
          this.setData({ result: res, showResult: true, chances, spinning: false });
        });
      })
      .catch(() => {
        this.setData({ spinning: false });
        this.load();
      });
  },

  // 高亮在奖池格子里快速转约三圈，缓慢停在中奖格
  spinTo(targetIndex: number, done: () => void) {
    const n = this.data.pool.length;
    if (!n) { done(); return; }
    const totalSteps = n * 3 + targetIndex;
    let step = 0;
    const tick = () => {
      this.setData({ activeIndex: step % n });
      if (step >= totalSteps) { done(); return; }
      step++;
      const remain = totalSteps - step;
      const delay = remain > 6 ? 70 : 70 + (7 - remain) * 48;
      setTimeout(tick, delay);
    };
    tick();
  },

  noop() {},

  onCloseResult() {
    this.setData({ showResult: false });
  },

  onGoCoupons() {
    wx.navigateTo({ url: '/pages/coupons/coupons' });
  },

  onGoShop() {
    wx.switchTab({ url: '/pages/shop/shop' });
  },
});
