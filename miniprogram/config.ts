// 服务器地址集中配置：小程序内所有请求都从这里读取（app.js 也会 require 本文件），上线时只改这里一处即可
// - 生产必须用 https 域名，并在微信公众平台「开发管理-服务器域名」里配置为合法域名
// - 本地用微信开发者工具调试时，可临时改成 'http://localhost:3000' 并勾选「不校验合法域名」
// - 注意：config.ts 和 app.js 均已统一指向本文件，不要在其他文件里再写死地址
export const API_HOST = 'http://localhost:3000';
export const baseUrl = `${API_HOST}/api/v1`;
export const imageBase = API_HOST;
