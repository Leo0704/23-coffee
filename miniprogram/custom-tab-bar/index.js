Component({
  data: {
    selected: 0,
    list: [
      { pagePath: '/pages/index/index', text: '首页', icon: 'home' },
      { pagePath: '/pages/works/works', text: '作品集', icon: 'gallery' },
      { pagePath: '/pages/shop/shop', text: '选购', icon: 'shop' },
      { pagePath: '/pages/profile/profile', text: '我的', icon: 'me' },
    ],
  },
  methods: {
    switchTab(e) {
      const path = e.currentTarget.dataset.path;
      const index = e.currentTarget.dataset.index;
      wx.switchTab({ url: path });
      this.setData({ selected: index });
    },
  },
});
