/**
 * 纯逻辑单测：微信支付 V3 的签名 / 验签 / 回调解密。
 *
 * 这块错了的表现是「验签失败」或「解密失败」——线上就是收不到款，而且很难靠人工发现。
 * 用临时生成的 RSA 密钥对模拟「商户私钥 + 平台证书」，不依赖任何真实凭据，任何环境都能跑。
 */
import * as crypto from 'crypto';
import {
  buildSignatureString,
  signMessage,
  signPayParams,
  verifyNotifySignature,
  decryptResource,
  isWxPayV3Configured,
} from './wxpay-v3';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const API_V3_KEY = 'a'.repeat(32);
const BASE_ENV = process.env;

function setEnv(extra: Record<string, string> = {}) {
  process.env = {
    ...BASE_ENV,
    WX_MCH_ID: '1234567890',
    WX_PAY_SERIAL_NO: 'ABCDEF1234567890',
    WX_PAY_API_V3_KEY: API_V3_KEY,
    WX_PAY_PRIVATE_KEY: privateKey as string,
    WX_PAY_PLATFORM_CERT: publicKey as string,
    ...extra,
  };
}

beforeEach(() => setEnv());
afterAll(() => {
  process.env = BASE_ENV;
});

describe('V3 请求签名', () => {
  it('待签名串按规范拼装（METHOD\\nURL\\ntimestamp\\nnonce\\nbody\\n，结尾换行不能少）', () => {
    expect(buildSignatureString('POST', '/v3/pay/transactions/jsapi', '1700000000', 'abc', '{}')).toBe(
      'POST\n/v3/pay/transactions/jsapi\n1700000000\nabc\n{}\n',
    );
  });

  it('签出的串能被对应公钥验回（RSA-SHA256）', () => {
    const sig = signMessage('hello\nworld\n');
    const ok = crypto.verify(
      'RSA-SHA256',
      Buffer.from('hello\nworld\n'),
      publicKey as string,
      Buffer.from(sig, 'base64'),
    );
    expect(ok).toBe(true);
  });

  it('小程序 paySign 对「appId\\ntimeStamp\\nnonceStr\\npackage」签名，改一个参数就验不过', () => {
    const sig = signPayParams('wxappid', '1700000000', 'nonce1', 'prepay_id=abc');
    const base = 'wxappid\n1700000000\nnonce1\nprepay_id=abc\n';
    expect(crypto.verify('RSA-SHA256', Buffer.from(base), publicKey as string, Buffer.from(sig, 'base64'))).toBe(true);
    const tampered = 'wxappid\n1700000000\nnonce1\nprepay_id=TAMPERED\n';
    expect(crypto.verify('RSA-SHA256', Buffer.from(tampered), publicKey as string, Buffer.from(sig, 'base64'))).toBe(false);
  });
});

describe('V3 回调验签', () => {
  const body = JSON.stringify({ id: 'evt-1', event_type: 'TRANSACTION.SUCCESS' });
  const timestamp = '1700000000';
  const nonce = 'abc123';

  const sign = (t = timestamp, n = nonce, b = body) =>
    crypto.sign('RSA-SHA256', Buffer.from(`${t}\n${n}\n${b}\n`), privateKey as string).toString('base64');

  it('签名正确 → 通过', () => {
    expect(verifyNotifySignature({ timestamp, nonce, body, signature: sign() })).toBe(true);
  });

  it('改 body / 改 timestamp / 改 nonce → 一律拒绝（防伪造回调骗发货）', () => {
    const signature = sign();
    expect(verifyNotifySignature({ timestamp, nonce, body: body + ' ', signature })).toBe(false);
    expect(verifyNotifySignature({ timestamp: '1700000001', nonce, body, signature })).toBe(false);
    expect(verifyNotifySignature({ timestamp, nonce: 'other', body, signature })).toBe(false);
  });

  it('缺字段 → 拒绝，不做任何默认放行', () => {
    expect(verifyNotifySignature({ timestamp: '', nonce, body, signature: sign() })).toBe(false);
    expect(verifyNotifySignature({ timestamp, nonce, body, signature: '' })).toBe(false);
  });

  it('平台证书没配 → 拒绝而不是抛异常', () => {
    setEnv({ WX_PAY_PLATFORM_CERT: '' });
    expect(verifyNotifySignature({ timestamp, nonce, body, signature: sign() })).toBe(false);
  });
});

describe('V3 回调解密', () => {
  const encrypt = (plain: string, aad = 'transaction') => {
    const nonce = 'aaaaaaaaaaaa'; // GCM 要求 12 字节
    const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(API_V3_KEY, 'utf8'), Buffer.from(nonce, 'utf8'));
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return {
      ciphertext: Buffer.concat([enc, cipher.getAuthTag()]).toString('base64'),
      nonce,
      associated_data: aad,
    };
  };

  it('能解出原始交易明文', () => {
    const payload = { out_trade_no: 'OK123', transaction_id: 'TX1', trade_state: 'SUCCESS', amount: { total: 100 } };
    expect(decryptResource(encrypt(JSON.stringify(payload)))).toEqual(payload);
  });

  it('密文被篡改 → 抛错（GCM 校验兜住，不会静默放行）', () => {
    const r = encrypt(JSON.stringify({ a: 1 }));
    const buf = Buffer.from(r.ciphertext, 'base64');
    buf[0] = buf[0] ^ 0xff;
    expect(() => decryptResource({ ...r, ciphertext: buf.toString('base64') })).toThrow();
  });

  it('APIv3 密钥长度不对 → 抛错', () => {
    setEnv({ WX_PAY_API_V3_KEY: 'short' });
    expect(() => decryptResource(encrypt('{}'))).toThrow(/32/);
  });
});

describe('V3 配置就绪判断', () => {
  it('五项齐备 → true', () => {
    expect(isWxPayV3Configured()).toBe(true);
  });

  it('缺任一项 → false', () => {
    setEnv({ WX_PAY_PRIVATE_KEY: '' });
    expect(isWxPayV3Configured()).toBe(false);
  });
});
