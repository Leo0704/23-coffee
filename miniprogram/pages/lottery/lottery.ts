import { api } from '../../services/api';
import { performLogin } from '../../utils/login';

const app = getApp<IAppOption>();

/** 分 → 元（保留 2 位，去掉多余的 .00） */
const yuan = (cents: any) => {
  const v = Number(cents) || 0;
  return v % 100 === 0 ? String(v / 100) : (v / 100).toFixed(2);
};

Page({
  data: {
    pool: [] as any[], // {id,name,type,amountText}
    tickets: 0,
    enabled: false,
    closed: false, // 活动关闭
    loading: true,
    spinning: false,
    activeIndex: -1,
    result: null as any,
    showResult: false,
    isLogin: false,
    isMember: false,
    budget: null as any,
    ruleLines: [] as string[],
  },

  onShow() {
    const token = wx.getStorageSync('token');
    this.setData({ isLogin: !!token });
    if (token) this.load();
    else {
      this.setData({ loading: false, closed: false, pool: [], tickets: 0, enabled: false });
    }
  },

  onLogin() {
    performLogin({
      app,
      succeed: () => {
        this.setData({ isLogin: true });
        this.load();
      },
    });
  },

  async load() {
    this.setData({ loading: true });
    try {
      const d: any = await api.getLottery();
      const ruleLines = [
        '会员每笔实付订单得 1 张抽奖券（0 元单不送）',
        '立减 / 免单 / 神秘奖 直接返到余额，下次点单可用，不能提现',
        '奖池按月设预算，发完只出「谢谢参与」',
      ];
      this.setData({
        pool: d.pool || [],
        tickets: d.tickets || 0,
        isMember: !!d.isMember,
        budget: d.budget || null,
        enabled: !!d.enabled,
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
    if (!this.data.isMember) {
      wx.showToast({ title: '充值成为会员后才能抽奖', icon: 'none' });
      return;
    }
    if (!this.data.tickets) {
      wx.showToast({ title: '抽奖券用完啦，去下个单吧', icon: 'none' });
      return;
    }
    this.setData({ spinning: true });
    api
      .drawLottery()
      .then((res: any) => {
        const name = res && res.name;
        const idx = (this.data.pool || []).findIndex((p: any) => p.name === name);
        const target = idx >= 0 ? idx : 0;
        this.spinTo(target, () => {
          const amount = Number(res?.amountCents) || 0;
          this.setData({
            result: {
              ...res,
              amountText: amount > 0 ? yuan(amount) : '',
              isCash: amount > 0,
            },
            showResult: true,
            tickets: Math.max(0, this.data.tickets - 1),
            spinning: false,
          });
        });
      })
      .catch((e: any) => {
        this.setData({ spinning: false });
        wx.showToast({ title: e?.message || '抽奖失败，请重试', icon: 'none' });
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
      if (this._spinEnded) return;
      this.setData({ activeIndex: step % n });
      if (step >= totalSteps) { done(); return; }
      step++;
      const remain = totalSteps - step;
      const delay = remain > 6 ? 70 : 70 + (7 - remain) * 48;
      this._spinTimer = setTimeout(tick, delay);
    };
    tick();
  },

  onUnload() {
    this._spinEnded = true;
    if (this._spinTimer) { clearTimeout(this._spinTimer); this._spinTimer = null; }
  },

  noop() {},

  onCloseResult() {
    this.setData({ showResult: false });
    this.load(); // 刷新余额相关展示（中奖金额已进余额）
  },

  onGoShop() {
    wx.switchTab({ url: '/pages/shop/shop' });
  },

  onGoMember() {
    wx.navigateTo({ url: '/pages/member/member' });
  },
});
