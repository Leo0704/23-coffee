Component({
  properties: {
    // 标题模式：传了 title 就显示「返回箭头 + 标题」，不传则显示店名 Logo
    title: { type: String, value: '' },
    // 是否显示返回箭头（默认：有 title 就显示）
    back: { type: Boolean, value: true },
    // 是否在文档流里占位（二级页用，避免内容顶到屏幕最上沿）
    placeholder: { type: Boolean, value: false }
  },
  data: {
    statusBarHeight: 20,
    navHeight: 44
  },
  lifetimes: {
    attached() {
      // 用胶囊的位置反推导航行高度，保证标题和胶囊永远在同一行
      try {
        const rect = wx.getMenuButtonBoundingClientRect();
        const statusBarHeight = wx.getWindowInfo().statusBarHeight;
        // 导航行高度 = 胶囊高度 + 上下对称留白
        const gap = rect.top - statusBarHeight;
        this.setData({ statusBarHeight, navHeight: rect.height + gap * 2 });
      } catch (e) {
        // 取不到就退回默认值
        this.setData({ statusBarHeight: 20, navHeight: 44 });
      }
    }
  },
  methods: {
    onBack() {
      const pages = getCurrentPages();
      if (pages.length > 1) {
        wx.navigateBack();
      } else {
        // 没有上一页（比如扫码/分享直达），退回首页
        wx.reLaunch({ url: '/pages/index/index' });
      }
    }
  }
});
