// ============================================================
// 服务器地址集中配置（小程序内所有请求都从这里读；勿在其他文件再写死地址）
//
// 按小程序运行环境自动注入，发布/体验版不用手改代码：
//   - 正式版 / 体验版  → PROD_API_HOST（须 https 合法域名，微信公众平台「开发管理-服务器域名」配置）
//   - 开发版（开发者工具/预览）→ DEV_API_HOST（本机/局域网）
// 真机调试开发版时，把 DEV_API_HOST 改成电脑局域网 IP（手机与电脑同一 Wi-Fi）。
// ============================================================
const PROD_API_HOST = 'https://api.okaycake.com'; // TODO 上线前确认为正式域名
const DEV_API_HOST = 'http://192.168.1.247:3000';

function detectEnv(): string {
  try {
    const acc: any = wx.getAccountInfoSync && wx.getAccountInfoSync();
    const env = acc && acc.miniProgram && acc.miniProgram.envVersion;
    return env || 'develop';
  } catch {
    return 'develop';
  }
}
// 'release' 正式版 / 'trial' 体验版 → 生产地址；其余（develop 开发版）→ 本地地址
const isProdBuild = detectEnv() !== 'develop';

export const API_HOST = isProdBuild ? PROD_API_HOST : DEV_API_HOST;
export const baseUrl = `${API_HOST}/api/v1`;
export const imageBase = API_HOST;

// 是否本地/开发环境：地址是局域网 IP / localhost / 127.0.0.1 即开发调试（用于显示“调试登录”等仅本地能力）
export const isLocalDev = !isProdBuild && /(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(API_HOST);

// 积分兑换所需积分：与后端 member.constants.ts 的 REDEEM_POINTS 保持一致（改动需同步两处）
export const REDEEM_POINTS = 300;
