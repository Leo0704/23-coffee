import { baseUrl, imageBase } from './config';
import { logInfo, logWarn } from './utils/log';
import { flushTrack } from './utils/track';

// 字体版本号：**重跑 scripts/subset-font.py 换过字体内容后必须 +1**。
// 服务端给字体发的是 Cache-Control: immutable, max-age=31536000（缓存一年），
// URL 不变浏览器就永远不会再请求——不换版本号，重新子集化后的新字用户根本拿不到。
// 渲染层缓存出怪问题时（net::ERR_CACHE_MISS）也能靠换版本号强制重新拉取。
const FONT_VERSION = 5; // 2026-12-11 恢复霞鹜文楷子集（站酷快乐体、龙藏体试过都不合，已回退；版本号必须一路递增防缓存）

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

// 扫桌码进来：微信不把参数直接给 query，而是把 scene 塞在 query.scene 里（扫码时值会被 URL 编码）。
// 两个入口都要接：冷启动走 onLaunch，已在小程序里再扫一次走 onShow（微信会直接把用户带到目标页，
// 但 onShow 仍会带上新的 scene）。不接 onShow 的后果：顾客已经开着小程序，再扫邻桌的码仍算旧桌号。
function captureDineTable(options: any) {
  const raw = options?.query?.scene;
  if (!raw) return;
  let scene = String(raw);
  try { scene = decodeURIComponent(scene); } catch (e) { /* 没编码过就不用解，接着往下走 */ }
  const m = /^t(\d{1,3})$/.exec(scene);
  if (!m) return;
  const tableNo = Number(m[1]);
  if (!tableNo) return;
  // 先存下来，不做「这桌存不存在」的校验：校验要请求后端，而 onLaunch 里发请求会拖慢启动，
  // 且校验失败也不该阻断进店。真正校验在菜单页做（见 menu.ts onLoad）。
  // 用 storage 而非 globalData：小程序被杀进程后 globalData 会丢，而顾客接个电话再回来很常见。
  try { wx.setStorageSync('dine:table:pending', tableNo); } catch (e) { /* 存储异常不该挡住进店 */ }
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
    // 字体请求放在 onLaunch 的**第一行**（早于 invite / 桌码捕获与登录态读取）：
    // 字体是异步加载的，1.1MB 在弱网下要 1–3 秒，这段时间页面会用系统字体渲染、
    // 到位后重排（用户看到文字「跳」一下）。请求发得越早，首屏落进系统字体的窗口越短。
    // 下面几行都是同步的 storage 读取，耗时可忽略，但顺序上让它们排在字体后面更划算。
    //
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
      source: `url("${imageBase}/uploads/fonts/hand-cn.woff?v=${FONT_VERSION}")`,
      scopes: ['webview', 'native'],
      // 成功也要留痕：开发者工具会报一条 net::ERR_CACHE_MISS，但那是它自己第二个请求不走缓存的假警报
      // （真机/PC 显示正常，官方文档也写明「工具里提示 Failed to load font 可以忽略」）。
      // 有了这行日志，下次一眼就能分清「真失败」（有 fail 那行中文）还是「工具误报」（只有这行）。
      success: () => logInfo('font', 'HandCN 加载成功'),
      // 字体缺失或加载失败会静默回退系统字体——必须留痕，否则线上无从察觉
      fail: (err: any) => logWarn('font', 'HandCN 加载失败，已回退系统字体', err),
    });

    captureInvite(options);
    captureDineTable(options);

    const token = wx.getStorageSync('token');
    const userInfo = wx.getStorageSync('userInfo');
    if (token) this.globalData.token = token;
    if (userInfo) this.globalData.userInfo = userInfo;
  },
  onShow(options: any) {
    captureInvite(options);
    captureDineTable(options);
  },
  // 切后台时把攒着的埋点冲掉（进程可能被回收）
  onHide() {
    flushTrack();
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