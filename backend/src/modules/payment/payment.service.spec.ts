/**
 * 纯逻辑单测：不依赖 DB/Redis，任何环境直接 `npm test` 可跑。
 * 覆盖支付回调的 XML 解析/签名校验（支付生命线的第一道防线）。
 */
import { PaymentService } from '../../modules/payment/payment.service';

// sign/verifySign 内部读 process.env.WX_PAY_KEY，因此构造时保持环境变量就位；
// 全部断言结束后在 afterAll 里恢复。私有方法经 (as any) 访问。
let prevEnv: NodeJS.ProcessEnv;
const PAY_KEY = 'k1234567890abcdef1234567890abcd';

beforeAll(() => {
  prevEnv = process.env;
  process.env = { ...prevEnv, WX_PAY_KEY: PAY_KEY };
});

afterAll(() => {
  process.env = prevEnv;
});

function makePayment(): any {
  return new PaymentService({} as any, {} as any, {} as any, {} as any, {} as any) as any;
}

describe('PaymentService 纯逻辑', () => {
  it('XML 解析：剥根标签 + CDATA 还原', () => {
    const svc = makePayment();
    const xml =
      '<xml><return_code><![CDATA[SUCCESS]]></return_code><out_trade_no>OK20240101120000123456</out_trade_no><total_fee>12500</total_fee></xml>';
    const out = svc.fromXml(xml);
    expect(out.return_code).toBe('SUCCESS');
    expect(out.out_trade_no).toBe('OK20240101120000123456');
    expect(out.total_fee).toBe('12500');
  });

  it('toXml → fromXml 往返一致', () => {
    const svc = makePayment();
    const obj = { a: '1', b: '中文值', c: '' };
    const back = svc.fromXml(svc.toXml(obj));
    expect(back).toEqual({ a: '1', b: '中文值', c: '' });
  });

  it('签名校验：同参数重算一致通过，篡改金额后失败', () => {
    const svc = makePayment();
    const params: any = {
      appid: 'wx123',
      mch_id: '100',
      out_trade_no: 'OK20240101120000123456',
      total_fee: '12500',
      transaction_id: 'TX1',
      return_code: 'SUCCESS',
      result_code: 'SUCCESS',
    };
    params.sign = svc.sign(params);
    expect(svc.verifySign(params)).toBe(true);

    // 篡改金额 → 验签失败（防少付/伪造）
    const tampered = { ...params, total_fee: '100' };
    expect(svc.verifySign(tampered)).toBe(false);
    // 金额相同但 sign 被改 → 失败
    const badSign = { ...params, sign: '0'.repeat(32) };
    expect(svc.verifySign(badSign)).toBe(false);
  });

  it('验签前剔除 sign 字段与空值', () => {
    const svc = makePayment();
    const a: any = { b: '2', a: '1', empty: '', sign: '' };
    a.sign = svc.sign(a);
    // sign 计算时排除了 empty 与 sign 本身；重复计算应得到相同结果
    expect(svc.verifySign(a)).toBe(true);
  });
});
