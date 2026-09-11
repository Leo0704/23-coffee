/**
 * 微信支付 APIv3 · 密码学工具（请求签名 / 回调验签 / 回调解密 / 小程序二次签名）
 *
 * 与 V2 的根本差别，也是这次迁移的全部原因：
 *   - 请求签名：V2 用 MD5(参数拼串 + &key=)，密钥对称且以明文参与签名；
 *     V3 用 SHA256-RSA 非对称签名——商户私钥签、微信用商户证书公钥验，私钥不出机器。
 *   - 回调：V2 是明文 XML + MD5 验签；V3 是 RSA 验签 + AES-256-GCM 加密载荷，
 *     真正的交易信息在 resource.ciphertext 里，要用 APIv3 密钥解。
 *   - 应答：V2 回 XML；V3 回 JSON，且失败要用 4xx/5xx，微信才会重试。
 *
 * 这个文件只放「配置读取 + 纯密码学」，不碰数据库与网络——便于单测把它整体覆盖住。
 * 资金主链路的密码学一旦错了，表现是"验签失败"或"解密失败"，很难靠人工发现。
 */
import * as crypto from 'crypto';
import { readFileSync } from 'fs';

/** 私钥/证书既能填 PEM 内容、也能填文件路径：含 PEM 头就当内容，否则当路径读 */
function readPem(value: string, label: string): string {
  const v = (value || '').trim();
  if (!v) throw new Error(`${label} 未配置`);
  if (v.includes('-----BEGIN')) return v;
  try {
    return readFileSync(v, 'utf8');
  } catch {
    throw new Error(`${label} 读取失败：既不是 PEM 内容，也不是可读的文件路径（${v}）`);
  }
}

export function getMchId(): string {
  return process.env.WX_MCH_ID || '';
}

/** 商户 API 证书序列号，出现在 Authorization 头里，微信用它找对应公钥 */
export function getSerialNo(): string {
  return process.env.WX_PAY_SERIAL_NO || '';
}

export function getApiV3Key(): string {
  return process.env.WX_PAY_API_V3_KEY || '';
}

/** V3 是否具备发起请求/验签/解密的全部要素 */
export function isWxPayV3Configured(): boolean {
  return !!(
    getMchId() &&
    getSerialNo() &&
    getApiV3Key() &&
    process.env.WX_PAY_PRIVATE_KEY &&
    process.env.WX_PAY_PLATFORM_CERT
  );
}

function loadPrivateKey(): crypto.KeyObject {
  return crypto.createPrivateKey(readPem(process.env.WX_PAY_PRIVATE_KEY || '', 'WX_PAY_PRIVATE_KEY（商户私钥）'));
}

function loadPlatformPublicKey(): crypto.KeyObject {
  const pem = readPem(process.env.WX_PAY_PLATFORM_CERT || '', 'WX_PAY_PLATFORM_CERT（平台证书/微信支付公钥）');
  // createPublicKey 同时接受 X.509 证书与 PUBLIC KEY 两种 PEM，
  // 于是「平台证书」与较新的「微信支付公钥」模式可以用同一份代码验签。
  return crypto.createPublicKey(pem);
}

// ── 请求签名 ────────────────────────────────────────────────

/** V3 待签名串规范：METHOD\nURL_PATH\ntimestamp\nnonce\nbody\n（结尾的换行不能少） */
export function buildSignatureString(
  method: string,
  urlPath: string,
  timestamp: string,
  nonce: string,
  body: string,
): string {
  return `${method}\n${urlPath}\n${timestamp}\n${nonce}\n${body}\n`;
}

export function signMessage(message: string): string {
  return crypto.sign('RSA-SHA256', Buffer.from(message, 'utf8'), loadPrivateKey()).toString('base64');
}

/**
 * 生成调用 V3 接口所需的 Authorization 头。
 * urlPath 必须是带 query 的真实路径（如 /v3/pay/transactions/jsapi），不能只是域名。
 */
export function buildAuthorization(method: string, urlPath: string, body: string): string {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(16).toString('hex');
  const signature = signMessage(buildSignatureString(method, urlPath, timestamp, nonce, body));
  return (
    'WECHATPAY2-SHA256-RSA2048 ' +
    `mchid="${getMchId()}",` +
    `nonce_str="${nonce}",` +
    `signature="${signature}",` +
    `timestamp="${timestamp}",` +
    `serial_no="${getSerialNo()}"`
  );
}

// ── 回调验签与解密 ──────────────────────────────────────────

/** 用平台证书/微信支付公钥校验回调签名。任何异常都视为验签失败（宁可拒收，不放行伪造回调）。 */
export function verifyNotifySignature(params: {
  timestamp: string;
  nonce: string;
  body: string;
  signature: string;
}): boolean {
  const { timestamp, nonce, body, signature } = params;
  if (!timestamp || !nonce || !body || !signature) return false;
  try {
    const message = `${timestamp}\n${nonce}\n${body}\n`;
    return crypto.verify(
      'RSA-SHA256',
      Buffer.from(message, 'utf8'),
      loadPlatformPublicKey(),
      Buffer.from(signature, 'base64'),
    );
  } catch {
    return false;
  }
}

/** 解密回调的 resource（AES-256-GCM，密钥为 APIv3 密钥，密文末尾 16 字节是 authTag） */
export function decryptResource(resource: {
  ciphertext: string;
  nonce: string;
  associated_data?: string;
}): any {
  const key = getApiV3Key();
  if (key.length !== 32) throw new Error('WX_PAY_API_V3_KEY 必须是 32 位字符');
  const raw = Buffer.from(resource.ciphertext, 'base64');
  const authTag = raw.subarray(raw.length - 16);
  const ciphertext = raw.subarray(0, raw.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key, 'utf8'), Buffer.from(resource.nonce, 'utf8'));
  decipher.setAuthTag(authTag);
  decipher.setAAD(Buffer.from(resource.associated_data || '', 'utf8'));
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

// ── 小程序调起支付（二次签名）────────────────────────────────

/** 小程序 wx.requestPayment 的 paySign：对待签名串同样做 SHA256-RSA，signType 为 RSA */
export function signPayParams(appId: string, timeStamp: string, nonceStr: string, packageStr: string): string {
  return signMessage(`${appId}\n${timeStamp}\n${nonceStr}\n${packageStr}\n`);
}
