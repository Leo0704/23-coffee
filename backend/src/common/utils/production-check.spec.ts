/**
 * 纯逻辑单测：不依赖 DB/Redis/网络，任何环境直接 `npm test` 可跑。
 * 覆盖生产环境启动闸门——这块配错不会让进程起不来，只会让顾客付款那一刻失败，
 * 所以要用测试钉死「示例占位值必须被拦下」。
 */

// 闸门靠日志讲清问题，测试里不必真的写日志
jest.mock('../logger/logger', () => ({
  getLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

const BASE_ENV = process.env;

/** 模块在加载期读取 NODE_ENV，故每次都重新加载 */
function loadCheck(env: Record<string, string | undefined>) {
  jest.resetModules();
  process.env = { ...BASE_ENV, ...env } as NodeJS.ProcessEnv;
  return require('./production-check').assertProductionEnv as () => void;
}

/** 一套格式合法的真实参数，用于验证「配好了就放行」 */
const REAL = {
  WX_APPID: 'wx1234567890abcdef',
  WX_SECRET: 'a'.repeat(32),
  WX_MCH_ID: '1234567890',
  WX_NOTIFY_URL: 'https://api.example.com/api/v1/internal/payment/wx-callback',
  // APIv3 凭据：私钥/证书填 PEM 内容即可（闸门只校验形态，不会真去解析密钥）
  WX_PAY_SERIAL_NO: 'ABCDEF1234567890',
  WX_PAY_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----',
  WX_PAY_API_V3_KEY: 'a'.repeat(32),
  WX_PAY_PLATFORM_CERT: '-----BEGIN CERTIFICATE-----\nMIIC\n-----END CERTIFICATE-----',
  // 数据库/Redis 口令与异常到账告警 webhook 同为生产 fatal 项
  MYSQL_ROOT_PASSWORD: 'root-pass-strong-123',
  MYSQL_PASSWORD: 'db-pass-strong-123',
  REDIS_PASSWORD: 'redis-pass-strong-123',
  // 本站密钥：格式合法的强随机值（WX_PAY_DISABLED 也不豁免）
  JWT_SECRET: 'j'.repeat(64),
  AES_KEY: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  PHONE_HASH_SALT: 'salt-strong-random-123456',
  ADMIN_PASS_HASH: 'scrypt:c2FsdHNhbHRzYWx0c2FsdA==:aGFzaHZhbHVlZm9ydGVzdA==',
  ALERT_WECOM_WEBHOOK: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=9f8e7d6c5b4a3210fedcba',
};

afterAll(() => {
  jest.resetModules();
  process.env = BASE_ENV;
});

describe('生产环境启动闸门 assertProductionEnv', () => {
  it('生产 + 照抄示例占位值 → 拒绝启动，并逐项点名', () => {
    const check = loadCheck({
      NODE_ENV: 'production',
      WX_APPID: 'wx0000000000000000',
      WX_SECRET: '0'.repeat(32),
      WX_MCH_ID: '0000000000',
      WX_PAY_SERIAL_NO: '0'.repeat(16),
      WX_PAY_API_V3_KEY: '0'.repeat(32),
      WX_NOTIFY_URL: 'https://api.example.com/api/v1/internal/payment/wx-callback',
    });
    expect(check).toThrow(/WX_APPID/);
    expect(check).toThrow(/WX_SECRET/);
    expect(check).toThrow(/WX_MCH_ID/);
    expect(check).toThrow(/WX_PAY_SERIAL_NO/);
    expect(check).toThrow(/WX_PAY_PRIVATE_KEY/);
    expect(check).toThrow(/WX_PAY_API_V3_KEY/);
    expect(check).toThrow(/WX_PAY_PLATFORM_CERT/);
  });

  it('生产 + 参数完全没配 → 拒绝启动', () => {
    const check = loadCheck({ NODE_ENV: 'production', ...Object.fromEntries(Object.keys(REAL).map((k): [string, any] => [k, undefined])) });
    expect(check).toThrow(/WX_APPID/);
  });

  it('生产 + 回调地址是 http → 拒绝启动（微信回调走不通）', () => {
    const check = loadCheck({
      NODE_ENV: 'production',
      ...REAL,
      WX_NOTIFY_URL: 'http://api.example.com/api/v1/internal/payment/wx-callback',
    });
    expect(check).toThrow(/WX_NOTIFY_URL/);
  });

  it('生产 + 参数齐备且格式正确 → 放行', () => {
    const check = loadCheck({ NODE_ENV: 'production', ...REAL });
    expect(check).not.toThrow();
  });

  it('生产 + 显式 WX_PAY_DISABLED=true 且口令就位 → 放行（不接线上支付的逃生舱）', () => {
    const check = loadCheck({
      NODE_ENV: 'production',
      WX_PAY_DISABLED: 'true',
      MYSQL_ROOT_PASSWORD: REAL.MYSQL_ROOT_PASSWORD,
      MYSQL_PASSWORD: REAL.MYSQL_PASSWORD,
      REDIS_PASSWORD: REAL.REDIS_PASSWORD,
      JWT_SECRET: REAL.JWT_SECRET,
      AES_KEY: REAL.AES_KEY,
      PHONE_HASH_SALT: REAL.PHONE_HASH_SALT,
      ADMIN_PASS_HASH: REAL.ADMIN_PASS_HASH,
    });
    expect(check).not.toThrow();
  });

  it('生产 + 抄开发示例密钥（全零 AES / dev 示例 JWT / 残缺 scrypt 口令）→ 拒绝启动并点名', () => {
    expect(loadCheck({ NODE_ENV: 'production', ...REAL, AES_KEY: '0'.repeat(32) })).toThrow(/AES_KEY/);
    expect(loadCheck({ NODE_ENV: 'production', ...REAL, JWT_SECRET: 'dev-only-please-replace-with-openssl-rand-hex-32' })).toThrow(/JWT_SECRET/);
    expect(loadCheck({ NODE_ENV: 'production', ...REAL, ADMIN_PASS_HASH: 'scrypt:xxx' })).toThrow(/ADMIN_PASS_HASH/);
    expect(loadCheck({ NODE_ENV: 'production', ...REAL, PHONE_HASH_SALT: '' })).toThrow(/PHONE_HASH_SALT/);
  });

  it('生产 + WX_PAY_DISABLED=true 但 DB 口令仍是示例值 → 仍拒绝启动（逃生舱不豁免基础设施口令）', () => {
    const check = loadCheck({
      NODE_ENV: 'production',
      WX_PAY_DISABLED: 'true',
      MYSQL_ROOT_PASSWORD: 'change-me-strong-root-pass',
      MYSQL_PASSWORD: REAL.MYSQL_PASSWORD,
      REDIS_PASSWORD: REAL.REDIS_PASSWORD,
    });
    expect(check).toThrow(/MYSQL_ROOT_PASSWORD/);
  });

  it('生产 + webhook 是模板占位 key（your-key-here）→ 拒绝启动（格式合法也算未配）', () => {
    const check = loadCheck({
      NODE_ENV: 'production',
      ...REAL,
      ALERT_WECOM_WEBHOOK: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=your-key-here',
    });
    expect(check).toThrow(/ALERT_WECOM_WEBHOOK/);
  });

  it('生产 + 未配告警 webhook → 拒绝启动（异常到账没人能收到提醒）', () => {
    const check = loadCheck({ NODE_ENV: 'production', ...REAL, ALERT_WECOM_WEBHOOK: undefined });
    expect(check).toThrow(/ALERT_WECOM_WEBHOOK/);
  });

  it('生产 + webhook 不是企业微信地址 → 拒绝启动', () => {
    const check = loadCheck({ NODE_ENV: 'production', ...REAL, ALERT_WECOM_WEBHOOK: 'https://example.com/hook' });
    expect(check).toThrow(/ALERT_WECOM_WEBHOOK/);
  });

  it('生产 + DB/Redis 口令还是示例 change-me → 拒绝启动', () => {
    const check = loadCheck({
      NODE_ENV: 'production',
      ...REAL,
      MYSQL_ROOT_PASSWORD: 'change-me-strong-root-pass',
      MYSQL_PASSWORD: 'change-me-strong-db-pass',
      REDIS_PASSWORD: 'change-me-strong-redis-pass',
    });
    expect(check).toThrow(/MYSQL_ROOT_PASSWORD/);
    expect(check).toThrow(/MYSQL_PASSWORD/);
    expect(check).toThrow(/REDIS_PASSWORD/);
  });

  it('生产 + 只缺订阅模板 → 放行（站内通知可兜底，不该挡住上线）', () => {
    const check = loadCheck({ NODE_ENV: 'production', ...REAL, WX_TPL_ORDER_PAID: undefined });
    expect(check).not.toThrow();
  });

  it('开发环境 + 全是占位值 → 放行（本地本来就用不上真实参数）', () => {
    const check = loadCheck({ NODE_ENV: 'development', WX_APPID: 'wx0000000000000000', WX_PAY_API_V3_KEY: '0'.repeat(32) });
    expect(check).not.toThrow();
  });
});
