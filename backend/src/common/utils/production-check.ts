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
  // 以下缺失不拒启：站内通知可兜底，只是顾客收不到微信推送
  { key: 'WX_TPL_ORDER_PAID', label: '订阅消息模板·支付成功', fatal: false, check: notEmpty },
  // 未接线：系统无「出餐」状态，填了也不会发出（要做取餐提醒需先加出餐环节）
  { key: 'WX_TPL_ORDER_READY', label: '订阅消息模板·可取餐', fatal: false, check: notEmpty },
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

  // 明确的逃生舱：确实不做线上支付时，用显式开关跳过，而不是让占位值静默通过
  if (process.env.WX_PAY_DISABLED === 'true') {
    log.warn('WX_PAY_DISABLED=true，已跳过线上支付参数校验：小程序内将无法完成线上付款');
    for (const p of soft) log.warn({ key: p.key }, `${p.label}未配置：${p.reason}`);
    return;
  }

  for (const p of soft) log.warn({ key: p.key }, `${p.label}未配置：${p.reason}`);

  if (fatal.length) {
    const lines = fatal.map((p) => `  - ${p.key}（${p.label}）：${p.reason}`).join('\n');
    log.error({ keys: fatal.map((p) => p.key) }, '生产环境微信支付参数校验未通过，拒绝启动');
    throw new Error(
      '生产环境启动中止：以下微信参数未正确配置，线上收款会直接失败。\n' +
        lines +
        '\n请对照 env.prod.example 填入真实值后重启。' +
        '若本次确实不接线上支付，可显式设置 WX_PAY_DISABLED=true 跳过本校验。',
    );
  }

  log.info('生产环境配置校验通过：微信支付参数已就位');
}
