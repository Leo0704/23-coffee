#!/usr/bin/env node
/**
 * 上线前 P0 自检（零依赖，node 直接跑）
 *
 * 为什么要有它：「代码就绪」和「业务可上线」是两件事。域名、备案、商户号、
 * 隐私指引这四样缺任何一个，正式版打开就是白屏或收不了钱，但它们都不在代码里，
 * CI 也照不到。本脚本把那四样变成可执行检查，上线前跑一遍，全绿才提审。
 *
 * 检查内容：
 *   1) 小程序生产域名是不是真实 https 域名，且 DNS 能解析
 *   2) 生产 .env 里的微信支付参数是不是真实值（照抄示例占位值会挂）
 *   3) 支付回调域名与小程序接口域名是否一致（不一致回调收不到）
 *   4) 小程序 AppID 是否还是空的/测试号
 *   5) 隐私声明与 sitemap 是否就位
 *   6) 订阅消息模板 ID（支付成功是否配齐；另两个无触发点，如实提示）
 *   7) 生产 TLS 证书是否覆盖 api/admin 两个域名且未临近过期（仅生产 .env 时查）
 *
 * 用法：node scripts/preflight-check.mjs
 *   · 本地跑：校验小程序侧配置（域名 / AppID / 隐私 / sitemap）
 *   · 服务器跑（项目根有生产 .env 时）：额外校验微信支付参数
 * 退出码：0 = 无阻断项；1 = 有未通过项
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { promises as dns } from 'node:dns';
import { X509Certificate } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const passed = [];
const failed = [];
const warned = [];
const skipped = [];
// 脚本管不了、必须人去平台上确认的事，如实列出来，不假装通过
const manual = [
  '微信公众平台 → 开发管理 → 服务器域名：request / downloadFile / uploadFile 均填生产域名（https）',
  '微信公众平台 → 设置 → 服务内容声明 →《用户隐私保护指引》：声明「位置信息」（未声明时位置接口直接报 errno 112）',
  '微信公众平台 → 版本管理：上传体验版并走完「1 分钱验收」4 单',
  '微信支付商户平台：把该小程序 AppID 关联上，支付授权目录按提示填',
  'ICP 备案：国内服务器域名须完成备案（未备案时 80/443 会被拦，DNS 能解析并不代表已放行）',
  '资质材料：营业执照、食品经营许可、隐私协议文本',
];

const ok = (name, detail = '') => passed.push({ name, detail });
const bad = (name, detail, fix) => failed.push({ name, detail, fix });
// 警告：不阻断上线（有兜底），但必须显式提醒——这类"以为配了其实空着"最容易上线后才发现
const warn = (name, detail, fix) => warned.push({ name, detail, fix });

/** 与后端 production-check.ts 同源的占位值识别 */
function isPlaceholder(v) {
  const s = (v || '').trim();
  if (!s) return true;
  if (/^0+$/.test(s)) return true;
  if (/^wx0+$/i.test(s)) return true;
  if (/^change-me/i.test(s)) return true;
  return false;
}

function parseEnv(content) {
  const map = {};
  for (const line of content.split('\n')) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i < 0) continue;
    // 按 dotenv 惯例剥掉行内注释：`#` 前有空白才算注释，避免误伤值里的 #
    const value = s.slice(i + 1).trim().replace(/\s+#.*$/, '');
    map[s.slice(0, i).trim()] = value;
  }
  return map;
}

/** 域名解析探测：带超时，避免网络受限时长时间卡住。返回解析到的 IP；解析失败返回 null */
function resolveHost(hostname, timeoutMs = 5000) {
  return Promise.race([
    dns
      .lookup(hostname)
      .then((r) => r.address)
      .catch(() => null),
    new Promise((r) => setTimeout(() => r(null), timeoutMs)),
  ]);
}

/**
 * 判断解析结果是不是「黑洞地址」。
 * 企业/运营商 DNS、沙箱环境常把所有域名解析到保留段（实测沙箱会把不存在的域名也解析到 198.18.x.x），
 * 这时「能解析」说明不了任何事——必须报「无法判定」，绝不能放行成一个假的 ✅。
 */
function isSinkhole(ip) {
  if (!ip) return true;
  if (/^198\.1[89]\./.test(ip)) return true; // RFC 2544 基准测试段，DNS 拦截重灾区
  if (/^0\./.test(ip) || ip === '127.0.0.1' || ip === '::1') return true;
  if (/^10\./.test(ip) || /^192\.168\./.test(ip)) return true; // 私网
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true; // 私网
  return false;
}

// ---------- 1. 小程序生产域名 ----------
const configPath = resolve(root, 'miniprogram/config.ts');
let prodHost = '';
if (existsSync(configPath)) {
  const m = readFileSync(configPath, 'utf8').match(/PROD_API_HOST\s*=\s*['"]([^'"]+)['"]/);
  if (m) prodHost = m[1].trim();
}

async function checkProdHost() {
  if (!prodHost) {
    return bad('生产接口域名', 'config.ts 里没找到 PROD_API_HOST', '在 miniprogram/config.ts 设置 PROD_API_HOST');
  }
  let u;
  try {
    u = new URL(prodHost);
  } catch {
    return bad('生产接口域名', `不是合法 URL：${prodHost}`, '改成形如 https://api.你的域名.com');
  }
  if (u.protocol !== 'https:') {
    return bad('生产接口域名', `${prodHost} 不是 https`, '小程序只允许 https 请求（本地调试才用 http）');
  }
  const ip = await resolveHost(u.hostname);
  if (!ip) {
    return bad(
      '生产接口域名',
      `${prodHost} 解析不了（域名未注册 / 未做解析 / 未备案，或本机网络受限）`,
      '先购买域名并做 A 记录指向服务器；国内服务器还需完成 ICP 备案',
    );
  }
  if (isSinkhole(ip)) {
    return bad(
      '生产接口域名',
      `${prodHost} 解析到 ${ip}（保留地址，疑似被本机/企业/沙箱 DNS 拦截），无法据此判定域名是否可用`,
      '请在服务器或家用网络上重跑本脚本；若那里也解析不到，说明域名未注册 / 未解析 / 未备案',
    );
  }
  ok('生产接口域名', `${prodHost} → ${ip}`);
}

// ---------- 2. 生产 .env 微信参数 ----------
const envFile = ['.env', '.env.production'].map((f) => resolve(root, f)).find((p) => existsSync(p));
let envMap = {};
// 仓库里的 .env 是本地开发配置（NODE_ENV=development、回调指 localhost），
// 拿它校验支付参数是误报；只有服务器上的生产 .env 才该被查。
let envIsProd = false;

function checkWxEnv() {
  if (!envFile) {
    skipped.push({
      name: '生产 .env',
      detail: '未找到 .env（本地属正常）。部署后请在服务器项目根目录重跑本脚本',
    });
    return;
  }
  envMap = parseEnv(readFileSync(envFile, 'utf8'));
  envIsProd = (envMap.NODE_ENV || '') === 'production';

  if (!envIsProd) {
    skipped.push({
      name: '生产 .env',
      detail: `找到的 .env 是本地开发配置（NODE_ENV=${envMap.NODE_ENV || '未设置'}），已跳过支付参数校验；部署后在服务器重跑本脚本`,
    });
    return;
  }

  const items = [
    ['WX_APPID', '小程序 AppID'],
    ['WX_SECRET', 'AppSecret'],
    ['WX_MCH_ID', '微信支付商户号'],
    ['WX_NOTIFY_URL', '支付回调地址'],
    // APIv3 凭据（2026-09 从 V2 迁到 V3 后新增）：签名、验签、解密各需其一
    ['WX_PAY_SERIAL_NO', '商户 API 证书序列号'],
    ['WX_PAY_PRIVATE_KEY', '商户私钥'],
    ['WX_PAY_API_V3_KEY', 'APIv3 密钥'],
    ['WX_PAY_PLATFORM_CERT', '平台证书/微信支付公钥'],
  ];
  for (const [key, label] of items) {
    const v = envMap[key];
    if (isPlaceholder(v)) bad(`.env · ${key}`, `${label}未配置或仍是示例占位值`, `在 .env 填入真实的${label}`);
  }
  if (envMap.WX_NOTIFY_URL && !/^https:\/\//i.test(envMap.WX_NOTIFY_URL)) {
    bad('.env · WX_NOTIFY_URL', '回调地址不是 https', '微信回调不接受 http');
  }
  if (!failed.some((f) => f.name.startsWith('.env'))) ok('.env 微信参数', '支付参数已就位');
}

// ---------- 3. 回调域名与接口域名是否一致 ----------
function checkNotifyHostMatch() {
  // 只比对生产 .env：本地 .env 的回调指 localhost，比对没有意义
  if (!envIsProd) return;
  const notify = envMap.WX_NOTIFY_URL;
  if (!notify || !prodHost) return;
  try {
    const a = new URL(notify).hostname;
    const b = new URL(prodHost).hostname;
    if (a === b) ok('回调域名一致', a);
    else bad('回调域名一致', `回调域名 ${a} 与小程序接口域名 ${b} 不一致`, '两者应指同一个已备案域名，否则微信回调收不到');
  } catch {
    /* 上面已单独报过格式问题 */
  }
}

// ---------- 6. 订阅消息模板 ID ----------
// 只有「支付成功」会发微信订阅消息。退款是店主线下人工办理，不给顾客发通知。
function checkSubscribeTemplates() {
  if (!envIsProd) return; // 与支付参数同口径：只查生产 .env
  if (isPlaceholder(envMap.WX_TPL_ORDER_PAID)) {
    warn(
      '订阅消息·支付成功',
      'WX_TPL_ORDER_PAID 为空：顾客支付后只收到小程序站内通知，收不到微信服务通知',
      'mp 后台「功能 → 订阅消息」→ 公共模板库选「订单支付成功通知」，把模板 ID 填进 .env',
    );
  } else {
    ok('订阅消息·支付成功', '模板 ID 已配置');
  }
}

// ---------- 4. 小程序 AppID ----------
function checkAppId() {
  const p = resolve(root, 'miniprogram/project.config.json');
  if (!existsSync(p)) return bad('小程序 AppID', '找不到 project.config.json', '');
  let appid = '';
  try {
    appid = JSON.parse(readFileSync(p, 'utf8')).appid || '';
  } catch {
    return bad('小程序 AppID', 'project.config.json 解析失败', '');
  }
  if (isPlaceholder(appid)) {
    return bad('小程序 AppID', `当前值「${appid || '空'}」不是正式 AppID`, '改成已认证小程序后台的 AppID（测试号无法提审、也关联不了支付）');
  }
  ok('小程序 AppID', `${appid}（请在公众平台确认该号已认证）`);
}

// ---------- 5. 隐私声明 + sitemap ----------
function checkPrivacyAndSitemap() {
  const p = resolve(root, 'miniprogram/app.json');
  if (!existsSync(p)) return bad('app.json', '找不到 miniprogram/app.json', '');
  let app;
  try {
    app = JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return bad('app.json', 'miniprogram/app.json 解析失败', '');
  }

  const declared = app.requiredPrivateInfos || [];
  const need = ['getLocation', 'chooseLocation'];
  const missing = need.filter((n) => !declared.includes(n));
  if (missing.length) {
    bad('隐私接口声明', `requiredPrivateInfos 缺 ${missing.join(' / ')}`, '写进 app.json 的 requiredPrivateInfos');
  } else {
    // 微信 app.json 里这个 key 是字面量 "scope.userLocation"，不是嵌套的 scope.userLocation 对象
    const desc = app.permission?.['scope.userLocation']?.desc;
    if (!desc) bad('定位用途说明', 'app.json 缺 permission.scope.userLocation.desc', '补一句给用户看的用途说明');
    else ok('隐私接口声明', `已声明 ${need.join(' / ')}`);
  }

  const loc = app.sitemapLocation;
  if (!loc) bad('sitemap 配置', 'app.json 未声明 sitemapLocation', '加 "sitemapLocation": "sitemap.json"');
  else if (!existsSync(resolve(root, 'miniprogram', loc))) bad('sitemap 配置', `声明了 ${loc} 但文件不存在`, '补上 sitemap.json');
  else ok('sitemap 配置', loc);
}

// ---------- 7. 生产 TLS 证书（域名匹配 + 有效期）----------
// 仓库/开发机 certs/ 里可能躺着旧域名自签证书，tar 上行会把它带上服务器：
// TLS 能握手但域名不符，微信/浏览器直接拒——只查生产 .env 在场的场景（服务器），本地不误报。
function checkTlsCert() {
  if (!envIsProd) return;
  const p = resolve(root, 'certs/fullchain.pem');
  if (!existsSync(p)) {
    bad('TLS 证书', 'certs/fullchain.pem 不存在，nginx.conf.prod 起不来', '在服务器上跑 bash scripts/cert.sh issue 签发（或把正式证书放到 certs/）');
    return;
  }
  let cert;
  try {
    cert = new X509Certificate(readFileSync(p));
  } catch {
    bad('TLS 证书', 'certs/fullchain.pem 不是合法 PEM 证书', '确认放的是 fullchain.pem（证书链）而不是私钥或其他文件');
    return;
  }
  // 期望覆盖：小程序接口域名（config.ts 的 PROD_API_HOST）+ 对应的 admin 子域
  const want = [];
  try {
    const apiHost = new URL(prodHost).hostname;
    want.push(apiHost);
    const labels = apiHost.split('.');
    if (labels.length > 2) want.push(['admin', ...labels.slice(1)].join('.'));
  } catch { /* prodHost 格式问题上面已报 */ }
  // 按条目精确匹配（子串匹配会放行 api.23isok.online.evil.com 这类后缀欺骗）；通配 *.example.com 视为覆盖其直接子域
  const sans = (cert.subjectAltName || '')
    .split(',')
    .map((s) => s.trim().replace(/^DNS:/i, ''))
    .filter(Boolean);
  const covered = (h) =>
    sans.some((s) => s === h || (s.startsWith('*.') && h.endsWith(s.slice(1)) && h.split('.').length === s.split('.').length));
  const missing = want.filter((h) => !covered(h));
  if (!want.length) return; // prodHost 非法时上面已报过错，这里不重复报、也不假装通过
  if (missing.length) {
    bad(
      'TLS 证书',
      `证书未覆盖 ${missing.join('、')}（当前 SAN: ${sans.join(', ') || '无'}），疑似开发机旧证书`,
      '在服务器上重新签发：bash scripts/cert.sh issue，不要直接把本机 certs/ 打包上传',
    );
    return;
  }
  const daysLeft = Math.floor((Date.parse(cert.validTo) - Date.now()) / 86400000);
  if (daysLeft < 21) {
    bad('TLS 证书', `只剩 ${daysLeft} 天到期`, 'bash scripts/cert.sh renew，并确认续期 crontab 已装（server-init.sh 会自动写入）');
  } else {
    ok('TLS 证书', `${want.join(' / ')} · 还剩 ${daysLeft} 天`);
  }
}

// ---------- 执行 ----------
console.log('23COFFEE 上线前 P0 自检\n');
await checkProdHost();
checkWxEnv();
checkNotifyHostMatch();
checkTlsCert();
checkSubscribeTemplates();
checkAppId();
checkPrivacyAndSitemap();

console.log('—— 自动检查 ——');
for (const r of passed) console.log(`  ✅ ${r.name.padEnd(16)} ${r.detail}`);
for (const r of failed) {
  console.log(`  ❌ ${r.name.padEnd(16)} ${r.detail}`);
  if (r.fix) console.log(`     ${' '.repeat(16)} → ${r.fix}`);
}
for (const r of warned) {
  console.log(`  ⚠️  ${r.name.padEnd(16)} ${r.detail}`);
  if (r.fix) console.log(`     ${' '.repeat(16)} → ${r.fix}`);
}
for (const r of skipped) console.log(`  ·  ${r.name.padEnd(16)} ${r.detail}`);

console.log('\n—— 人工确认（脚本代查不了，必须你去平台上办）——');
for (const m of manual) console.log(`  · ${m}`);

const total = passed.length + failed.length + warned.length;
console.log('\n' + '─'.repeat(60));
console.log(`自动检查：${passed.length} 项通过 / ${failed.length} 项未通过 / ${warned.length} 项警告 / 共 ${total} 项`);
if (failed.length) {
  console.log('结论：未就绪。逐条修完上面的 ❌ 再提交审核。\n');
  process.exit(1);
}
if (warned.length) {
  console.log('结论：无阻断项；上面的 ⚠️ 不挡上线，但会影响顾客体感，建议一并处理。\n');
} else {
  console.log('结论：代码侧与配置侧全部就绪；再对着「人工确认」清单过一遍即可提审。\n');
}
