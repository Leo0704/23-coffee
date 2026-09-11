import { baseUrl, imageBase } from './config';
import { logWarn } from './utils/log';

interface AppGlobal {
  baseUrl: string;
  imageBase: string;
  token: string;
  userInfo: any;
}

// 分享带参：?invite=XXXX → 新用户登录时绑定推荐人。
// onLaunch 只在**冷启动**触发；用户从小程序后台点分享卡片进来只走 onShow——两处都得接，否则邀请码会丢。
function captureInvite(options: any) {
  const invite = options?.query?.invite || options?.query?.invitationCode;
  if (invite) wx.setStorageSync('pendingInvite', invite);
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
    captureInvite(options);

    // 全局加载手写中文字体：手机系统没有这套手写体，不加载真机会回退成默认正楷。
    //
    // ⚠️ 三个必须遵守的约束，改之前先读：
    //   1) 字体已子集化到 ~1.1MB（原字体 24MB）——微信官方文档明确「中文字体体积过大会出错」，
    //      换字体/加字后请重跑 `python scripts/subset-font.py`，不要直接改成完整字体；
    //   2) 用 .woff 而非 .woff2 ——官方文档写明「WOFF2 在低版本的 iOS 上会不兼容」；
    //   3) 服务端必须带 Access-Control-Allow-Origin，否则部分安卓机型（荣耀/vivo）会静默失败
    //      （见 backend/src/main.ts 的 useStaticAssets）。
    //   4) 参数名是 **`source`**，且值要写成 CSS 的 src 形式 `url("...")`——
    //      之前写的是 `url: '...'`，官方接口根本没有这个参数，字体从头到尾就没加载过。
    //      （装 miniprogram-api-typings 后才被类型检查暴露）
    wx.loadFontFace({
      global: true,
      family: 'HandCN',
      source: `url("${imageBase}/uploads/fonts/hand-cn.woff")`,
      scopes: ['webview', 'native'],
      success: () => {},
      // 字体缺失或加载失败会静默回退系统字体——必须留痕，否则线上无从察觉
      fail: (err: any) => logWarn('font', 'HandCN 加载失败，已回退系统字体', err),
    });

    const token = wx.getStorageSync('token');
    const userInfo = wx.getStorageSync('userInfo');
    if (token) this.globalData.token = token;
    if (userInfo) this.globalData.userInfo = userInfo;
  },
  onShow(options: any) {
    captureInvite(options);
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