// ============================================================
// 服务器地址集中配置（小程序内所有请求都从这里读；勿在其他文件再写死地址）
//
// 按小程序运行环境自动注入，发布/体验版不用手改代码：
//   - 正式版 / 体验版  → PROD_API_HOST（须 https 合法域名，微信公众平台「开发管理-服务器域名」配置）
//   - 开发版（开发者工具/预览）→ devApiHost（本地 storage 里设的值，默认 DEFAULT_DEV_API_HOST）
// 真机调试开发版时，用电脑局域网 IP 访问后端。
// **不用改代码**：在开发者工具 Console 里执行一次
//     wx.setStorageSync('devApiHost', 'http://192.168.<你电脑的IP>:3000')
// 即可覆盖（换 Wi-Fi 时改这个值就行，不会误提交进仓库）。
// ⚠️ 换 Wi-Fi / 路由器重启后电脑 IP 常变，这个默认值会失效：
//    表现是所有接口报 ERR_ADDRESS_UNREACHABLE。先 `ipconfig getifaddr en0` 查新 IP，
//    优先用上面的 setStorageSync 覆盖（它优先级高于本文件默认值）。
// 模拟器默认走 localhost：开发者工具跑在电脑本机，localhost 恒等于这台电脑，
// 不受换 Wi-Fi / DHCP 改 IP 影响（之前写死局域网 IP，换一次网就整站打不开）。
// 真机调试不适用 localhost（手机的 localhost 是手机自己），必须用上面的 setStorageSync 覆盖成电脑 IP。
// ============================================================
const PROD_API_HOST = 'https://api.23isok.online'; // 生产接口域名（须已 ICP 备案，并在微信公众平台「开发管理-服务器域名」登记）
const DEFAULT_DEV_API_HOST = 'http://localhost:3000'; // 模拟器用；真机调试请用 devApiHost 覆盖成电脑局域网 IP

// 本地调试地址：优先读开发者工具里设的 devApiHost，没设才用默认值
function devApiHost(): string {
  try {
    return wx.getStorageSync('devApiHost') || DEFAULT_DEV_API_HOST;
  } catch {
    return DEFAULT_DEV_API_HOST;
  }
}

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

export const API_HOST = isProdBuild ? PROD_API_HOST : devApiHost();
export const baseUrl = `${API_HOST}/api/v1`;
export const imageBase = API_HOST;

// 是否本地/开发环境：地址是局域网 IP / localhost / 127.0.0.1 即开发调试（用于显示“调试登录”等仅本地能力）
export const isLocalDev = !isProdBuild && /(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(API_HOST);

