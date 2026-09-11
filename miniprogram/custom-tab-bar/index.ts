Component({
  data: {
    selected: 0,
    // 未读红点数量（0 = 不显示），由 utils/badge.ts 写入
    unread: 0,
    list: [
      { pagePath: '/pages/index/index', text: '首页', icon: 'home' },
      { pagePath: '/pages/shop/shop', text: '点单', icon: 'shop' },
      { pagePath: '/pages/order/list', text: '订单', icon: 'order' },
      // badge: 未读红点挂在这一项（消息入口在「我的」）
      { pagePath: '/pages/profile/profile', text: '我的', icon: 'me', badge: true },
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
