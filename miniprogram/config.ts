// 服务器地址集中配置：小程序内所有请求都从这里读取（app.js 也会 require 本文件），上线时只改这里一处即可
// - 生产必须用 https 域名，并在微信公众平台「开发管理-服务器域名」里配置为合法域名
// - 本地用微信开发者工具调试时，可临时改成 'http://localhost:3000' 并勾选「不校验合法域名」
// - 注意：config.ts 和 app.js 均已统一指向本文件，不要在其他文件里再写死地址
// 本机开发：localhost 只能模拟器用，真机/图片加载请改成电脑的局域网 IP（下面已填）
// 上线后改成 https 正式域名，并在微信公众平台配好合法域名
export const API_HOST = 'http://192.168.1.247:3000';
export const baseUrl = `${API_HOST}/api/v1`;
export const imageBase = API_HOST;

// 是否本地/开发环境：后端地址是局域网 IP / localhost / 127.0.0.1 即开发调试（用于显示“调试登录”等仅本地能力）
export const isLocalDev = /(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(API_HOST);

// 积分兑换所需积分：与后端 member.constants.ts 的 REDEEM_POINTS 保持一致（改动需同步两处）
export const REDEEM_POINTS = 300;
