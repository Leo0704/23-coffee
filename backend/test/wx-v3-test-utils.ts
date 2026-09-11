/**
 * e2e 专用：构造能通过**真验签 + 真解密**的微信支付 V3 回调报文。
 *
 * 为什么自己造密钥，而不是 jest.mock 掉 verifyNotifySignature：
 *   mock 验签会让 e2e 退化成"只测业务分派"，而 V2→V3 迁移真正容易出事的地方恰恰是报文层——
 *   rawBody 是否保真、签名串换行有没有少、GCM 的 authTag 拼在密文头还是尾。
 *   这些 mock 掉就永远测不到，而它们错了的表现是"线上收不到任何回调"。
 *   运行时生成一对 RSA-2048 的开销约 50ms，换来整条回调链路端到端可信。
 *
 * 密钥只存在于本进程内存，不落盘、不进 git，与任何真实商户凭据无关。
 */
import * as crypto from 'crypto';

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const PRIVATE_PEM = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();

/** APIv3 密钥固定 32 字符（微信规范），AES-256-GCM 直接拿它当 key */
const API_V3_KEY = 'e2e-test-wxpay-apiv3-key'.padEnd(32, '0');
const MCH_ID = '0000000000';
const SERIAL_NO = 'E2ETESTSERIAL000000000000000000000001';

/**
 * 把 V3 所需凭据注入 process.env，必须在创建 Nest app **之前**调用
 * （payment.service 的 getMchId / wxpay-v3 的 readPem 都在运行期读 env）。
 */
export function installWxV3TestEnv(): void {
  process.env.WX_MCH_ID = MCH_ID;
  process.env.WX_PAY_SERIAL_NO = SERIAL_NO;
  process.env.WX_PAY_API_V3_KEY = API_V3_KEY;
  process.env.WX_PAY_PRIVATE_KEY = PRIVATE_PEM;
  process.env.WX_PAY_PLATFORM_CERT = PUBLIC_PEM;
}

/** 回调请求头（与 payment.controller 从 express 取的四个字段同名） */
export interface WxNotifyHeaders {
  timestamp: string;
  nonce: string;
  signature: string;
  serial: string;
}

let txnSeq = 0;

/**
 * 构造解密后的交易明文。字段名严格照 V3 规范：
 * trade_state（不是 V2 的 result_code）、amount.total（不是 V2 的 total_fee）、out_trade_no。
 */
export function wxV3Txn(
  opts: {
    out_trade_no: string;
    total: number;
    trade_state?: string;
    transaction_id?: string;
    mchid?: string | null;
    success_time?: string;
  } & Record<string, any>,
): any {
  txnSeq += 1;
  return {
    mchid: opts.mchid === null ? undefined : opts.mchid || MCH_ID,
    out_trade_no: opts.out_trade_no,
    transaction_id: opts.transaction_id || `TESTTX${Date.now()}${txnSeq}`,
    trade_state: opts.trade_state || 'SUCCESS',
    success_time: opts.success_time || new Date().toISOString(),
    amount: { total: opts.total, currency: 'CNY', payer_total: opts.total },
    payer: { openid: 'e2e-test-openid' },
    ...opts,
  };
}

/** AES-256-GCM 加密：与 decryptResource 严格互逆——authTag 拼在密文**末尾** 16 字节 */
function encryptResource(plain: any): any {
  const nonce = crypto.randomBytes(6).toString('hex'); // 12 字符 ASCII = GCM 标准 12 字节 iv
  const associatedData = 'transaction';
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(API_V3_KEY, 'utf8'), Buffer.from(nonce, 'utf8'), {
    authTagLength: 16,
  });
  cipher.setAAD(Buffer.from(associatedData, 'utf8'));
  const body = Buffer.concat([cipher.update(JSON.stringify(plain), 'utf8'), cipher.final()]);
  const withTag = Buffer.concat([body, cipher.getAuthTag()]);
  return {
    original_type: 'transaction',
    algorithm: 'AEAD_AES_256_GCM',
    nonce,
    associated_data: associatedData,
    ciphertext: withTag.toString('base64'),
  };
}

/**
 * 生成一份完整回调报文。返回值直接喂给 handleWxCallback(rawBody, headers)。
 *
 * 签名串规范：timestamp\nnonce\nbody\n（结尾换行不能少，且 body 必须是**未经二次序列化**的原始串——
 * 这也是 main.ts 里要用 json({verify}) 存 rawBody 的原因）。
 */
export function wxV3Notify(
  plain: any,
  opts: {
    /** 用错误密钥签名 → 期望服务端 401 拒收 */
    badSignature?: boolean;
    /** 事件类型，默认 TRANSACTION.SUCCESS */
    event_type?: string;
    /** 篡改信封（保留合法签名但改内容 → 验签必失败，等价于伪造报文） */
    eventTypeOverride?: string;
  } = {},
): { rawBody: string; headers: WxNotifyHeaders } {
  const envelope: any = {
    id: `TESTNOTIFY${Date.now()}${txnSeq}`,
    create_time: new Date().toISOString(),
    event_type: opts.event_type || 'TRANSACTION.SUCCESS',
    resource_type: 'encrypt-resource',
    summary: '支付成功',
    resource: encryptResource(plain),
  };
  const rawBody = JSON.stringify(envelope);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(16).toString('hex');
  const signature = opts.badSignature
    ? crypto.randomBytes(256).toString('base64')
    : crypto.sign('RSA-SHA256', Buffer.from(`${timestamp}\n${nonce}\n${rawBody}\n`, 'utf8'), PRIVATE_PEM).toString('base64');
  return { rawBody, headers: { timestamp, nonce, signature, serial: SERIAL_NO } };
}

/** 便捷版：一步到位拿到可直接 await 的参数元组 */
export function wxV3Callback(plain: any, opts?: Parameters<typeof wxV3Notify>[1]) {
  const { rawBody, headers } = wxV3Notify(plain, opts);
  return [rawBody, headers] as const;
}

/** 应答断言辅助：V3 成功应答是 { status: 200, body: { code: 'SUCCESS' } }，不再是 XML 字符串 */
export function wxV3IsOk(reply: any): boolean {
  return reply?.status === 200 && reply?.body?.code === 'SUCCESS';
}

/**
 * 给测试 app 装上与 main.ts 一致的 rawBody 抓取。
 *
 * 必须复刻：V3 验签算的是**原始报文**，一旦被 express 解析成对象再序列化回去，
 * 空格与字段顺序都会变，签名必然对不上。e2e 若不走这条中间件，
 * 「走 HTTP 入口」的覆盖就是假的（只能在测试里直调 service 绕过去）。
 */
export function installRawBodyParser(app: any, expressJson: any): void {
  app.use(expressJson({ limit: '10mb', verify: (req: any, _res: any, buf: Buffer) => { req.rawBody = buf.toString('utf8'); } }));
}

/**
 * 走 **生产真实入口** 投递一次回调：HTTP POST /api/v1/internal/payment/wx-callback。
 *
 * 为什么要走 HTTP 而不是直调 service：直调绕过了 payment.controller 的
 * rawBody 抓取、四个 Wechatpay-* 头的提取、以及 V3 应答码语义（失败必须 4xx/5xx
 * 微信才会重试）。这三处正是「线上收得到回调」的必要条件，此前 e2e 全部零覆盖。
 */
export async function postWxCallback(
  httpServer: any,
  plain: any,
  opts: { badSignature?: boolean; event_type?: string } = {},
): Promise<{ txn: any; status: number; body: any; headers: WxNotifyHeaders }> {
  const request: any = require('supertest');
  const { rawBody, headers } = wxV3Notify(plain, opts);
  const res = await request(httpServer)
    .post('/api/v1/internal/payment/wx-callback')
    .set('Content-Type', 'application/json')
    .set('Wechatpay-Timestamp', headers.timestamp)
    .set('Wechatpay-Nonce', headers.nonce)
    .set('Wechatpay-Signature', headers.signature)
    .set('Wechatpay-Serial', headers.serial)
    .send(rawBody);
  return { txn: plain, status: res.status, body: res.body, headers };
}

/** 走 HTTP 投递回调并断言成功；返回明文（供断言 transaction_id 等字段） */
export async function payOk(httpServer: any, plain: any): Promise<any> {
  const r = await postWxCallback(httpServer, plain);
  if (!(r.status === 200 && r.body?.code === 'SUCCESS')) {
    throw new Error(`回调应成功，实际 status=${r.status} body=${JSON.stringify(r.body)}`);
  }
  return r.txn;
}
