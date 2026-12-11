import { refreshUnreadBadge } from '../../utils/badge';
import { makeShare, makeTimeline } from '../../utils/share';
import { track } from '../../utils/track';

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

  // 点单界面的会员卡进玩法展示（介绍页）；从「我的」进的才是会员中心（账户页）
  onMember() {
    track('member_cta_click', { from: 'shop' });
    wx.navigateTo({ url: '/pages/member-intro/member-intro' });
  },

  // 门店页分享：想推荐这家店时（点单入口页）直接可转发
  onShareAppMessage() {
    return makeShare('23COFFEE · 堂食/自取/外卖都可下单', '/pages/shop/shop');
  },
  onShareTimeline() {
    return makeTimeline('23COFFEE · 堂食/自取/外卖都可下单');
  },
});
