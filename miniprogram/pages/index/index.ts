Page({
  onLoad(options: any) {
    const invite = options?.invite || options?.invitationCode;
    if (invite) wx.setStorageSync('pendingInvite', invite);
  },
  onShow() {
    const tb = (this as any).getTabBar && (this as any).getTabBar();
    if (tb) tb.setData({ selected: 0 });
  },
});
