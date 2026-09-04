Component({
  data: {
    selected: 0,
    list: [
      { pagePath: '/pages/index/index', text: '首页', icon: 'home' },
      { pagePath: '/pages/shop/shop', text: '点单', icon: 'shop' },
      { pagePath: '/pages/order/list', text: '订单', icon: 'order' },
      { pagePath: '/pages/profile/profile', text: '我的', icon: 'me' },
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
