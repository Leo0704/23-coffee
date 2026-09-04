import { baseUrl, imageBase } from './config';

interface AppGlobal {
  baseUrl: string;
  imageBase: string;
  token: string;
  userInfo: any;
}

App<{
  globalData: AppGlobal;
  setLogin: (token: string, userInfo: any) => void;
  logout: () => void;
}>({
  globalData: {
    baseUrl,
    imageBase,
    token: '',
    userInfo: null,
  },
  onLaunch(options: any) {
    // 分享带参：?invite=XXXX → 新用户登录时绑定推荐人
    const invite = options?.query?.invite || options?.query?.invitationCode;
    if (invite) wx.setStorageSync('pendingInvite', invite);

    // 全局加载手写中文字体：手机系统没有娃娃体/手注释体，不加载真机会回退正楷
    wx.loadFontFace({
      global: true,
      family: 'HandCN',
      url: `${imageBase}/uploads/fonts/hand-cn.ttf`,
      scopes: ['webview', 'native'],
      success: () => {},
      fail: () => {}, // 字体未上传或下载失败时静默回退系统字体
    });

    const token = wx.getStorageSync('token');
    const userInfo = wx.getStorageSync('userInfo');
    if (token) this.globalData.token = token;
    if (userInfo) this.globalData.userInfo = userInfo;
  },
  setLogin(token, userInfo) {
    this.globalData.token = token;
    this.globalData.userInfo = userInfo;
    wx.setStorageSync('token', token);
    wx.setStorageSync('userInfo', userInfo);
  },
  logout() {
    this.globalData.token = '';
    this.globalData.userInfo = null;
    wx.removeStorageSync('token');
    wx.removeStorageSync('userInfo');
  },
});