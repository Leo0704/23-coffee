// 服务器地址统一从 config.ts 读取（上线只改 config.ts 一处即可）
const { API_HOST } = require('./config');

App({
  globalData: {
    baseUrl: `${API_HOST}/api/v1`,
    imageBase: API_HOST,
    token: '',
    userInfo: null,
  },
  onLaunch() {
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