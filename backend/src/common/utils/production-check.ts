/**
 * 生产环境启动前置校验（fail-fast）
 *
 * 存在的理由：这些参数缺失或仍是示例占位值时，进程照样能起来、接口也照样返回 200，
 * 但顾客点下「付款」那一刻才失败——问题暴露在收银台，而不是启动日志里。
 * 宁可启动即崩（容器编排会重试并告警），也不要带着假参数对外营业。
 *
 * 与 jwt.ts / crypto.ts 的「密钥弱即拒启」同源：那里防的是被别人冒用，
 * 这里防的是自己没配好还以为配好了。
 */
import { existsSync } from 'fs';
import { getLogger } from '../logger/logger';

const log = getLogger('StartupCheck');

const isProd = process.env.NODE_ENV === 'production';

/** 识别示例 .env 里的占位值：空串、全 0、change-me 系列 */
function isPlaceholder(v: string): boolean {
  const s = (v || '').trim();
  if (!s) return true;
  if (/^0+$/.test(s)) return true; // WX_MCH_ID=0000000000 / WX_SECRET=000…0
  if (/^wx0+$/i.test(s)) return true; // WX_APPID=wx0000000000000000
  if (/^change-me/i.test(s)) return true;
  return false;
}

/** 返回 null 表示通过；返回字符串表示失败原因 */
const notEmpty = (v: string) => (isPlaceholder(v) ? '未配置或仍是示例占位值' : null);

/** 私钥/证书类配置：允许直接填 PEM 内容，也允许填一个可读的文件路径 */
const pemOrPath = (v: string): string | null => {
  const empty = notEmpty(v);
  if (empty) return empty;
  const s = v.trim();
  if (s.includes('-----BEGIN')) return null;
  return existsSync(s) ? null : '既不是 PEM 内容，也不是可读的文件路径';
};

interface Item {
  key: string;
  label: string;
  /** true = 缺失即拒绝启动；false = 只告警（有兜底链路） */
  fatal: boolean;
  check: (v: string) => string | null;
}

const ITEMS: Item[] = [
  {
    key: 'WX_APPID',
    label: '小程序 AppID',
    fatal: true,
    check: (v) => {
      const empty = notEmpty(v);
      if (empty) return empty;
      return /^wx[0-9a-f]{16}$/i.test(v.trim()) ? null : '格式不像小程序 AppID（应为 wx + 16 位十六进制）';
    },
  },
  {
    key: 'WX_SECRET',
    label: 'AppSecret',
    fatal: true,
    check: (v) => {
      const empty = notEmpty(v);
      if (empty) return empty;
      return v.trim().length === 32 ? null : 'AppSecret 应为 32 位字符';
    },
  },
  {
    key: 'WX_MCH_ID',
    label: '微信支付商户号',
    fatal: true,
    check: (v) => {
      const empty = notEmpty(v);
      if (empty) return empty;
      return /^\d{8,12}$/.test(v.trim()) ? null : '商户号应为纯数字（8-12 位）';
    },
  },
  // 以下 4 项是 APIv3 凭据（2026-09 从 V2 迁移）：请求签名/回调验签/报文解密各需其一，缺一不可
  { key: 'WX_PAY_SERIAL_NO', label: '商户 API 证书序列号', fatal: true, check: notEmpty },
  { key: 'WX_PAY_PRIVATE_KEY', label: '商户私钥', fatal: true, check: pemOrPath },
  {
    key: 'WX_PAY_API_V3_KEY',
    label: 'APIv3 密钥',
    fatal: true,
    check: (v) => {
      const empty = notEmpty(v);
      if (empty) return empty;
      return v.trim().length === 32 ? null : 'APIv3 密钥应为 32 位字符';
    },
  },
  { key: 'WX_PAY_PLATFORM_CERT', label: '平台证书/微信支付公钥', fatal: true, check: pemOrPath },
  {
    key: 'WX_NOTIFY_URL',
    label: '支付结果回调地址',
    fatal: true,
    check: (v) => {
      const empty = notEmpty(v);
      if (empty) return empty;
      return /^https:\/\//i.test(v.trim()) ? null : '必须是 https 地址（微信回调不接受 http）';
    },
  },
  // 数据库/Redis 口令：照抄 env.prod.example 的 change-me 系列示例值同样拒启
  //（compose 只绑本机时外部打不进来，但示例口令=RCE 前台无人知晓，上线口径必须拦）
  { key: 'MYSQL_ROOT_PASSWORD', label: 'MySQL root 密码', fatal: true, check: notEmpty },
  { key: 'MYSQL_PASSWORD', label: 'MySQL 业务库密码', fatal: true, check: notEmpty },
  { key: 'REDIS_PASSWORD', label: 'Redis 密码', fatal: true, check: notEmpty },
  // 异常到账告警出口：系统不做自动退款，真金到账全靠这条 webhook 把店主叫醒；
  // 未配时站内信是唯一出口（店主不打开后台就看不见），属于「钱丢了没人知道」级缺口，必须配。
  // 格式口径与 alert.ts 相同：必须是企业微信群机器人地址。WX_PAY_DISABLED=true 时随同支付参数一并豁免
  //（不接线上支付就不会有微信到账，也就没有需要告警的异常到账）。
  {
    key: 'ALERT_WECOM_WEBHOOK',
    label: '企业微信告警 webhook',
    fatal: true,
    check: (v) => {
      const empty = notEmpty(v);
      if (empty) return empty;
      const s = v.trim();
      // 占位 key 拉黑：env 模板里的 your-key-here 格式合法但投递必失败（企微 errcode 拒绝、仅 warn），
      // 比格式不对更危险——启动会打「校验通过」却永远收不到告警。和 change-me 口径一致拦下。
      if (/your[-_]|placeholder|change-me|xxxx|example/i.test(s)) return '仍是示例占位值（把 key= 后面换成真实机器人 key）';
      return /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[\w-]+$/.test(s)
        ? null
        : '不是企业微信机器人地址（应为 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...）';
    },
  },
  // 本站密钥/口令：照抄任意一份示例模板（dev 全零 AES、dev 示例 JWT、prod 模板的 change-me）
  // 都必须在启动期拦下——这些值公开可查，等于把钥匙挂在门口。WX_PAY_DISABLED 也不豁免（见 ALWAYS_FATAL）。
  {
    key: 'JWT_SECRET',
    label: 'JWT 签名密钥',
    fatal: true,
    check: (v) => {
      const empty = notEmpty(v);
      if (empty) return empty;
      if (v.trim() === 'dev-only-please-replace-with-openssl-rand-hex-32') return '仍是开发示例值，请用 `openssl rand -hex 32` 生成的强随机串替换';
      return v.trim().length >= 32 ? null : '至少 32 位，请用 `openssl rand -hex 32` 生成';
    },
  },
  {
    key: 'AES_KEY',
    label: '手机号加密密钥 AES_KEY',
    fatal: true,
    check: (v) => {
      const empty = notEmpty(v);
      if (empty) return empty;
      return v.trim().length >= 32 ? null : '至少 32 位，请用 `openssl rand -hex 16` 生成';
    },
  },
  {
    key: 'PHONE_HASH_SALT',
    label: '手机号哈希盐',
    fatal: true,
    check: (v) => {
      const empty = notEmpty(v);
      if (empty) return empty;
      return v.trim().length >= 16 ? null : '至少 16 位随机串，请用 `openssl rand -base64 24` 生成（上线后勿改，换盐会失效存量哈希）';
    },
  },
  {
    key: 'ADMIN_PASS_HASH',
    label: '后台登录密码哈希',
    fatal: true,
    check: (v) => {
      const empty = notEmpty(v);
      if (empty) return empty;
      return /^scrypt:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(v.trim())
        ? null
        : '格式应为 scrypt:<盐base64>:<哈希base64>（在 backend 目录执行 node scripts/gen-admin-hash.js 生成）';
    },
  },
  // 以下缺失不拒启：站内通知可兜底，只是顾客收不到微信推送
  { key: 'WX_TPL_ORDER_PAID', label: '订阅消息模板·支付成功', fatal: false, check: notEmpty },
  // 后台店铺选点用，缺了不影响顾客下单
  { key: 'QQ_MAP_KEY', label: '腾讯位置服务 Key', fatal: false, check: notEmpty },
];

/**
 * 在 bootstrap() 最开始调用。生产环境配置不合格时抛错，让进程直接退出。
 */
export function assertProductionEnv(): void {
  const problems = ITEMS.map((item) => ({
    key: item.key,
    label: item.label,
    fatal: item.fatal,
    reason: item.check(process.env[item.key] || ''),
  })).filter((p) => p.reason);

  const fatal = problems.filter((p) => p.fatal);
  const soft = problems.filter((p) => !p.fatal);

  // 开发环境不拦：本地本来就用不上真实商户参数，提示一句即可
  if (!isProd) {
    if (fatal.length) {
      log.warn(
        { keys: fatal.map((p) => p.key) },
        '开发环境：微信参数未配置（生产环境会拒绝启动，此处属正常）',
      );
    }
    return;
  }

  // 基础设施口令与任何模式无关、永远 fatal：WX_PAY_DISABLED 只豁免支付相关项，
  // 不能顺带放行照抄示例的 DB/Redis 口令（那等于现金模式下带着公开口令上线）。
  const ALWAYS_FATAL = new Set(['MYSQL_ROOT_PASSWORD', 'MYSQL_PASSWORD', 'REDIS_PASSWORD', 'JWT_SECRET', 'AES_KEY', 'PHONE_HASH_SALT', 'ADMIN_PASS_HASH']);
  let blocking = fatal;

  // 明确的逃生舱：确实不做线上支付时，用显式开关跳过支付相关校验，而不是让占位值静默通过
  if (process.env.WX_PAY_DISABLED === 'true') {
    log.warn('WX_PAY_DISABLED=true，已跳过微信支付相关校验：小程序内将无法完成线上付款');
    // webhook 一并豁免但必须留痕（它还承载对账/队列告警，静默跳过等于没人知道）
    if (fatal.some((p) => p.key === 'ALERT_WECOM_WEBHOOK')) {
      log.warn('ALERT_WECOM_WEBHOOK 未配置或无效：异常到账/对账漂移只能靠站内信，店主不打开后台看不见');
    }
    blocking = fatal.filter((p) => ALWAYS_FATAL.has(p.key));
    if (!blocking.length) {
      for (const p of soft) log.warn({ key: p.key }, `${p.label}未配置：${p.reason}`);
      return;
    }
    log.error({ keys: blocking.map((p) => p.key) }, '生产环境基础设施口令校验未通过，拒绝启动（WX_PAY_DISABLED 不豁免口令）');
  }

  for (const p of soft) log.warn({ key: p.key }, `${p.label}未配置：${p.reason}`);

  if (blocking.length) {
    const lines = blocking.map((p) => `  - ${p.key}（${p.label}）：${p.reason}`).join('\n');
    if (process.env.WX_PAY_DISABLED !== 'true') {
      log.error({ keys: blocking.map((p) => p.key) }, '生产环境配置校验未通过，拒绝启动');
    }
    // 逃生舱提示只在本批确实卡在支付相关项时才有意义，口令类问题别误导人去开开关
    const payBlocked = blocking.some((p) => !ALWAYS_FATAL.has(p.key));
    throw new Error(
      '生产环境启动中止：以下配置未正确配置，线上收款会直接失败。\n' +
        lines +
        '\n请对照 env.prod.example 填入真实值后重启。' +
        (payBlocked ? '若本次确实不接线上支付，可显式设置 WX_PAY_DISABLED=true 跳过支付相关校验。' : ''),
    );
  }

  log.info('生产环境配置校验通过：支付与基础设施参数已就位');
}
