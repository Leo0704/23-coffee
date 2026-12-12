import { api } from '../../services/api';
import { performLogin } from '../../utils/login';
import { makeShare, makeTimeline } from '../../utils/share';
import { formatDateTime } from '../../utils/format';
import { newIdemKey } from '../../utils/idempotency';
import { track } from '../../utils/track';
import { getMarketingHome, yuanText } from '../../utils/marketing';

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
    enabled: false,
    closed: false,
    loading: true,
    spinning: false,
    activeIndex: -1,
    result: null as any,
    showResult: false,
    isLogin: false,
    isMember: false,
    thresholdText: '100',
    ruleLines: [] as string[],
  },

  // 一次抽奖意图一把 key：失败保留（重试回放同一抽），成功才清空
  drawIdemKey: '' as string,

  onShow() {
    track('lottery_view');
    getMarketingHome().then((m) => this.setData({ thresholdText: yuanText(m.memberThresholdCents) }));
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
      const mk = await getMarketingHome();
      const ruleLines = [
        '会员每付款一单，送 1 次抽奖机会（0 元订单不送）',
        ...(mk.newcomerLotteryMode === 2 ? ['新朋友第一笔付款订单也送 1 次，不用先充值'] : []),
        ...(mk.newcomerLotteryMode === 1 ? ['好友邀请来的新朋友，第一笔付款订单也送 1 次'] : []),
        boxTotal > 0 ? `一箱 ${boxTotal} 张，抽一张少一张，抽完自动开下一箱` : '店主正在准备下一箱奖品',
        '每抽必有奖：红包和免单直接进余额，神秘礼品到店出示订单领取',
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
    // 有票就能抽（会员每单 / 新人首单）；没票的非会员引导入会
    if (!this.data.tickets && !this.data.isMember) {
      track('member_cta_click', { from: 'lottery' });
      wx.setStorageSync('member:pendingRecharge', '1'); wx.switchTab({ url: '/pages/member/member' });
      return;
    }
    if (!this.data.tickets) {
      wx.showToast({ title: '抽奖券用完啦，去下个单吧', icon: 'none' });
      return;
    }
    track('lottery_draw', { member: this.data.isMember ? 1 : 0 });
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
              // 邀请奖励只发给会员邀请人：非会员不展示「邀请好友你得 1 杯」，避免空头承诺
              canShare: (isGift || isFreeOrder) && this.data.isMember,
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

  shareTitle() {
    const result = this.data.result;
    if (this.data.showResult && result?.kind === 'freeOrder') {
      return '我刚在 23 Coffee 抽中整单免单！快来一起喝 ☕';
    }
    if (this.data.showResult && result?.kind === 'gift') {
      return '我刚在 23 Coffee 抽中神秘小礼物！快来一起碰碰运气 🎁';
    }
    if (this.data.hasFreeOrder && this.data.hasGift && this.data.boxTotal > 0) {
      return `23 Coffee 会员每单抽奖必有奖，最高免单 🎁`;
    }
    return '23 Coffee 会员每单抽奖必有奖，最高免单 ☕';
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
    wx.switchTab({ url: '/pages/menu/menu' });
  },

  onGoMember() {
    wx.switchTab({ url: '/pages/member/member' });
  },
});
