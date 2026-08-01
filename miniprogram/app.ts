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