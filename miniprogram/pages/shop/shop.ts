import { refreshUnreadBadge } from '../../utils/badge';
import { makeShare, makeTimeline } from '../../utils/share';

Page({
  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 1 });
    refreshUnreadBadge(tb);
  },

  onEnterMenu(e: any) {
    const mode = e.currentTarget.dataset.mode || 'pickup';
    wx.navigateTo({ url: `/pages/menu/menu?mode=${mode}` });
  },

  onMember() {
    wx.navigateTo({ url: '/pages/member/member' });
  },

  // 门店页分享：想推荐这家店时（点单入口页）直接可转发
  onShareAppMessage() {
    return makeShare('23COFFEE · 堂食/自取/外卖都可下单', '/pages/shop/shop');
  },
  onShareTimeline() {
    return makeTimeline('23COFFEE · 堂食/自取/外卖都可下单');
  },
});
