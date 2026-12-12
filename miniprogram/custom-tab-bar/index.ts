Component({
  data: {
    selected: 0,
    // 未读红点数量（0 = 不显示），由 utils/badge.ts 写入
    unread: 0,
    list: [
      { pagePath: '/pages/index/index', text: '首页', icon: 'home' },
      { pagePath: '/pages/menu/menu', text: '点单', icon: 'shop' },
      { pagePath: '/pages/order/list', text: '订单', icon: 'order' },
      // badge: 未读红点挂在会员项（消息通知入口在会员页链接里）
      { pagePath: '/pages/member/member', text: '会员', icon: 'me', badge: true },
    ],
  },
  methods: {
    switchTab(e) {
      const path = e.currentTarget.dataset.path;
      const index = Number(e.currentTarget.dataset.index);
      if (this.data.selected === index) return;
      this.setData({ selected: index });
      wx.switchTab({ url: path });
    },
  },
});
