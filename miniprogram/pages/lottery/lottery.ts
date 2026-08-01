import { api } from '../../services/api';

// 把后端返回的券信息，算成展示用的中文文案（金额=分，wxml 不方便算）
function couponView(c: any) {
  const yuan = (n: number) => (n / 100).toString();
  const isFree = c.type === 4; // 免单券：整单免单
  return {
    ...c,
    discountYuan: isFree ? '免单' : yuan(c.discountCents),
    cond: isFree ? '整单免单' : c.thresholdCents ? '满' + yuan(c.thresholdCents) + '可用' : '无门槛',
  };
}

Page({
  data: {
    pool: [] as any[],
    chances: 0,
    loading: true,
    spinning: false,
    activeIndex: -1,
    result: null as any,
    showResult: false,
  },

  onLoad() {
    this.load();
  },

  async load() {
    try {
      const d: any = await api.getLottery();
      this.setData({
        pool: (d.pool || []).map(couponView),
        chances: d.chances || 0,
        loading: false,
      });
    } catch {
      this.setData({ loading: false });
    }
  },

  onDraw() {
    if (this.data.spinning) return;
    if (!this.data.chances) {
      wx.showToast({ title: '机会用完啦，下单就能再抽', icon: 'none' });
      return;
    }
    this.setData({ spinning: true });
    api
      .drawLottery()
      .then((res: any) => {
        this.spinTo(res.index, () => {
          this.setData({ result: couponView(res), showResult: true, chances: this.data.chances - 1, spinning: false });
        });
      })
      .catch(() => {
        // 机会用完 / 网络异常：request 已统一弹提示，这里复位状态
        this.setData({ spinning: false });
        this.load();
      });
  },

  // 高亮在奖池格子里快速转约三圈，缓慢停在中奖格
  spinTo(targetIndex: number, done: () => void) {
    const n = this.data.pool.length;
    if (!n) {
      done();
      return;
    }
    const totalSteps = n * 3 + targetIndex; // 最后一步的 step 值，% n 正好等于中奖格
    let step = 0;
    const tick = () => {
      this.setData({ activeIndex: step % n });
      if (step >= totalSteps) {
        done();
        return;
      }
      step++;
      const remain = totalSteps - step;
      const delay = remain > 6 ? 70 : 70 + (7 - remain) * 48; // 越到最后越慢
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
