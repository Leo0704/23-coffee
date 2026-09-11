import { refreshUnreadBadge } from '../../utils/badge';
import { makeShare, makeTimeline } from '../../utils/share';

Page({
  onLoad(options: any) {
    const invite = options?.invite || options?.invitationCode;
    if (invite) wx.setStorageSync('pendingInvite', invite);
  },
  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 0 });
    refreshUnreadBadge(tb);
  },

  // 首页是分享落地页：带邀请码，新用户登录即绑定推荐人
  onShareAppMessage() {
    return makeShare('23COFFEE · 手作甜与咖啡，来一杯？', '/pages/index/index');
  },
  onShareTimeline() {
    return makeTimeline('23COFFEE · 手作甜与咖啡，来一杯？');
  },
});
