Page({
  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 1 });
  },

  onEnterMenu(e: any) {
    const mode = e.currentTarget.dataset.mode || 'pickup';
    wx.navigateTo({ url: `/pages/menu/menu?mode=${mode}` });
  },

  onMember() {
    wx.navigateTo({ url: '/pages/member/member' });
  },
});
