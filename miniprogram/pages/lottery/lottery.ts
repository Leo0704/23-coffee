import { api } from '../../services/api';
import { performLogin } from '../../utils/login';
import { makeShare, makeTimeline } from '../../utils/share';
import { formatDateTime } from '../../utils/format';
import { newIdemKey } from '../../utils/idempotency';

const app = getApp<IAppOption>();

/** 分 → 元（保留 2 位，去掉多余的 .00） */
const yuan = (cents: any) => {
  const v = Number(cents) || 0;
  return v % 100 === 0 ? String(v / 100) : (v / 100).toFixed(2);
};

const giftView = (gift: any) => ({
  ...gift,
  timeText: gift.createdAt ? formatDateTime(gift.createdAt) : '',
});

Page({
  data: {
    pool: [] as any[],
    tickets: 0,
    boxTotal: 0,
    hasFreeOrder: false,
    hasGift: false,
    pendingGifts: [] as any[],
    claimingGift: 0,
    enabled: false,
    closed: false,
    loading: true,
    spinning: false,
    activeIndex: -1,
    result: null as any,
    showResult: false,
    isLogin: false,
    isMember: false,
    ruleLines: [] as string[],
  },

  // 一次抽奖意图一把 key：失败保留（重试回放同一抽），成功才清空
  drawIdemKey: '' as string,

  onShow() {
    const token = wx.getStorageSync('token');
    this.setData({ isLogin: !!token });
    if (token) this.load();
    else {
      this.setData({ loading: false, closed: false, pool: [], tickets: 0, enabled: false, pendingGifts: [] });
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
      const boxTotal = Number(d.boxTotal) || 0;
      const ruleLines = [
        '会员每笔实付订单得 1 张抽奖券（0 元单不送）',
        boxTotal > 0 ? `每 ${boxTotal} 抽为一箱，固定数量洗牌，抽完自动开下一箱` : '店主正在装下一箱惊喜',
        '100% 有奖，红包与免单返到余额；神秘礼品到店出示领取',
        '余额只能店内消费，不能提现；礼品以中奖时保存的名称为准',
      ];
      this.setData({
        pool: d.pool || [],
        tickets: d.tickets || 0,
        boxTotal,
        hasFreeOrder: !!d.hasFreeOrder,
        hasGift: !!d.hasGift,
        pendingGifts: (d.pendingGifts || []).map(giftView),
        isMember: !!d.isMember,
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
      wx.navigateTo({ url: '/pages/member/member?recharge=1' });
      return;
    }
    if (!this.data.tickets) {
      wx.showToast({ title: '抽奖券用完啦，去下个单吧', icon: 'none' });
      return;
    }
    this.setData({ spinning: true });
    // 抽奖要消耗一张票：网络丢响应时用同一把幂等键重试，后端会回放同一抽，不会多扣一张票。
    // 只有拿到成功结果才轮换 key；失败保留，下一次点击仍是同一次抽奖意图。
    if (!this.drawIdemKey) this.drawIdemKey = newIdemKey();
    api
      .drawLottery(this.drawIdemKey)
      .then((res: any) => {
        this.drawIdemKey = '';
        const name = res && res.name;
        const idx = (this.data.pool || []).findIndex((p: any) => p.id === res?.prizeId || p.name === name);
        const target = idx >= 0 ? idx : 0;
        this.spinTo(target, () => {
          const amount = Number(res?.amountCents) || 0;
          const isGift = res?.kind === 'gift';
          const isFreeOrder = res?.kind === 'freeOrder';
          this.setData({
            result: {
              ...res,
              amountText: amount > 0 ? yuan(amount) : '',
              isCash: amount > 0,
              isGift,
              isFreeOrder,
              canShare: isGift || isFreeOrder,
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

  onClaimGift(e: any) {
    const logId = Number(e.currentTarget.dataset.id);
    if (!logId || this.data.claimingGift) return;
    const gift = (this.data.pendingGifts || []).find((g: any) => Number(g.logId || g.id) === logId);
    wx.showModal({
      title: '确认已当面领取？',
      content: `请先把本页出示给咖啡师，收到「${gift?.prizeName || gift?.name || '神秘礼品'}」后再确认。`,
      confirmText: '我已领取',
      success: async (r: any) => {
        if (!r.confirm) return;
        this.setData({ claimingGift: logId });
        try {
          await api.claimLotteryGift(logId);
          wx.showToast({ title: '已领取，记得带走小礼物' });
          await this.load();
        } catch (err: any) {
          // 重复领取说明已经核销过了：当成功处理，别让网络重试弹一个红叉
          if (String(err?.message || '').includes('已经领取')) {
            wx.showToast({ title: '这份礼品已领取', icon: 'success' });
            await this.load();
            return;
          }
          wx.showToast({ title: err?.message || '领取失败，请重试', icon: 'none' });
        } finally {
          this.setData({ claimingGift: 0 });
        }
      },
    });
  },

  shareTitle() {
    const result = this.data.result;
    if (this.data.showResult && result?.kind === 'freeOrder') {
      return '我刚在 23 Coffee 抽中整单免单！快来一起喝 ☕';
    }
    if (this.data.showResult && result?.kind === 'gift') {
      return '我刚在 23 Coffee 抽中神秘小礼物！快来一起碰碰运气 🎁';
    }
    if (this.data.hasFreeOrder && this.data.hasGift && this.data.boxTotal > 0) {
      return `23 Coffee 会员每单必中，每 ${this.data.boxTotal} 抽必出免单 & 神秘小礼 ☕`;
    }
    return '23 Coffee 会员每单必中红包或神秘小礼，最高免单 ☕';
  },

  onShareAppMessage() {
    return makeShare(this.shareTitle(), '/pages/index/index');
  },

  onShareTimeline() {
    return makeTimeline(this.shareTitle());
  },

  onUnload() {
    this._spinEnded = true;
    if (this._spinTimer) { clearTimeout(this._spinTimer); this._spinTimer = null; }
  },

  noop() {},

  onCloseResult() {
    this.setData({ showResult: false, result: null, activeIndex: -1 });
    this.load();
  },

  onGoShop() {
    wx.switchTab({ url: '/pages/shop/shop' });
  },

  onGoMember() {
    wx.navigateTo({ url: '/pages/member/member' });
  },
});
