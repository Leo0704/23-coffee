/**
 * 纯逻辑单测：V3 支付回调入口的第一道防线——验签、解密、商户号核对、交易状态。
 *
 * 这些分支都在触碰数据库之前就返回了（所以 prisma 传空对象即可），不依赖 DB/Redis。
 * 密码学本身的正确性由 wxpay-v3.spec.ts 覆盖；这里管的是「回调入口怎么用它、怎么应答」。
 */
import * as crypto from 'crypto';
import { PaymentService } from './payment.service';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const API_V3_KEY = 'a'.repeat(32);
const MCH_ID = '1234567890';
const TS = '1700000000';
const NONCE = 'abc123';
let prevEnv: NodeJS.ProcessEnv;

beforeAll(() => {
  prevEnv = process.env;
  process.env = {
    ...prevEnv,
    WX_MCH_ID: MCH_ID,
    WX_PAY_SERIAL_NO: 'SERIAL123',
    WX_PAY_API_V3_KEY: API_V3_KEY,
    WX_PAY_PRIVATE_KEY: privateKey as string,
    WX_PAY_PLATFORM_CERT: publicKey as string,
  };
});

afterAll(() => {
  process.env = prevEnv;
});

function makePayment(): any {
  return new PaymentService({} as any, {} as any, {} as any, {} as any) as any;
}

const signBody = (body: string) =>
  crypto.sign('RSA-SHA256', Buffer.from(`${TS}\n${NONCE}\n${body}\n`), privateKey as string).toString('base64');

/** 按 V3 规范给 body 签好名，返回一组回调请求头 */
const headers = (body: string) => ({ timestamp: TS, nonce: NONCE, signature: signBody(body) });

/** 造一个 V3 风格的加密 resource（明文就是回调的业务数据） */
function encryptResource(plain: object) {
  const nonce = 'aaaaaaaaaaaa'; // GCM 要求 12 字节
  const aad = 'transaction';
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(API_V3_KEY, 'utf8'), Buffer.from(nonce, 'utf8'));
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const enc = Buffer.concat([cipher.update(JSON.stringify(plain), 'utf8'), cipher.final()]);
  return {
    ciphertext: Buffer.concat([enc, cipher.getAuthTag()]).toString('base64'),
    nonce,
    associated_data: aad,
  };
}

const notifyBody = (plain: object, eventType = 'TRANSACTION.SUCCESS') =>
  JSON.stringify({ id: 'evt-1', event_type: eventType, resource: encryptResource(plain) });

describe('V3 回调入口 · 验签', () => {
  it('签名不对 → 401 拒绝（伪造回调骗不到发货）', async () => {
    const svc = makePayment();
    const body = notifyBody({ out_trade_no: 'OK1' });
    const res = await svc.handleWxCallback(body, { timestamp: TS, nonce: NONCE, signature: 'not-a-signature' });
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ code: 'FAIL', message: 'sign error' });
  });

  it('完全没带签名头 → 也拒绝', async () => {
    const svc = makePayment();
    expect((await svc.handleWxCallback('{}', {})).status).toBe(401);
  });
});

describe('V3 回调入口 · 解密与校验', () => {
  it('非支付成功事件 → 200 跳过，避免微信反复重推', async () => {
    const svc = makePayment();
    const body = notifyBody({ out_trade_no: 'OK1' }, 'REFUND.SUCCESS');
    const res = await svc.handleWxCallback(body, headers(body));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ code: 'SUCCESS' });
  });

  it('resource 解不开 → 400（回非 2xx 让微信重试）', async () => {
    const svc = makePayment();
    const body = JSON.stringify({
      id: 'evt-1',
      event_type: 'TRANSACTION.SUCCESS',
      resource: { ciphertext: 'bm90LWEtY2lwaGVy', nonce: 'aaaaaaaaaaaa', associated_data: 'transaction' },
    });
    const res = await svc.handleWxCallback(body, headers(body));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('decrypt error');
  });

  it('商户号不是自己的 → 400 拒绝（不把别人的回调当成自己的）', async () => {
    const svc = makePayment();
    const body = notifyBody({ mchid: '9999999999', out_trade_no: 'OK1', trade_state: 'SUCCESS' });
    const res = await svc.handleWxCallback(body, headers(body));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('mchid mismatch');
  });

  it('交易状态非 SUCCESS → 400，不发货', async () => {
    const svc = makePayment();
    const body = notifyBody({ mchid: MCH_ID, out_trade_no: 'OK1', trade_state: 'NOTPAY' });
    const res = await svc.handleWxCallback(body, headers(body));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('trade_state not success');
  });
});

describe('settleWxTransaction 流水与状态同事务', () => {
  const paidOrder = {
    id: 7,
    orderNo: 'O1',
    userId: 3,
    status: 1,
    finalAmount: 100,
    deliveryType: 1,
    payTradeNo: null as string | null,
  };

  function svcWith(prisma: any) {
    return new PaymentService(
      prisma,
      {} as any,
      { enqueueMaterialDeduct: jest.fn().mockResolvedValue(undefined), enqueueNotify: jest.fn() } as any,
      { onOrderPaid: jest.fn().mockResolvedValue(undefined) } as any,
    );
  }

  it('写流水失败时整笔回滚，并回 500，让微信重试', async () => {
    const tx = {
      order: { updateMany: jest.fn(async () => ({ count: 1 })) },
      orderStatusLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 1 }),
      },
      paymentTransaction: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockRejectedValue(new Error('ledger down')),
      },
    };
    const prisma: any = {
      order: { findUnique: jest.fn(async () => ({ ...paidOrder })), updateMany: jest.fn() },
      paymentTransaction: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(async (fn: any) => fn(tx)),
    };
    const res = await svcWith(prisma).settleWxTransaction({
      out_trade_no: 'O1',
      transaction_id: 'T1',
      trade_state: 'SUCCESS',
      amount: { total: 100 },
    });
    expect(res.status).toBe(500);
    expect(res.body.message).toBe('settle tx failed');
    expect(tx.order.updateMany).toHaveBeenCalled();
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('抢到状态时，改状态和写流水用的是同一个事务连接', async () => {
    const tx = {
      order: { updateMany: jest.fn(async () => ({ count: 1 })) },
      orderStatusLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 1 }),
      },
      paymentTransaction: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({ id: 1 }),
      },
    };
    const prisma: any = {
      order: { findUnique: jest.fn(async () => ({ ...paidOrder })) },
      paymentTransaction: { findUnique: jest.fn() },
      $transaction: jest.fn(async (fn: any) => fn(tx)),
    };
    const res = await svcWith(prisma).settleWxTransaction({
      out_trade_no: 'O1',
      transaction_id: 'T1',
      trade_state: 'SUCCESS',
      amount: { total: 100 },
    });
    expect(res.status).toBe(200);
    expect(tx.order.updateMany).toHaveBeenCalled();
    expect(tx.paymentTransaction.upsert).toHaveBeenCalled();
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('已付款但流水缺失时，重投会补写；补写失败回 500，不再短路成功', async () => {
    const prisma: any = {
      order: {
        findUnique: jest.fn(async () => ({ ...paidOrder, status: 2, payTradeNo: 'T1' })),
      },
      paymentTransaction: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockRejectedValue(new Error('ledger down')),
      },
      orderStatusLog: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn() },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    const res = await svcWith(prisma).settleWxTransaction({
      out_trade_no: 'O1',
      transaction_id: 'T1',
      trade_state: 'SUCCESS',
      amount: { total: 100 },
    });
    expect(res.status).toBe(500);
    expect(res.body.message).toBe('ledger repair failed');
  });

  it('组合单写流水失败不回成功', async () => {
    const tx = {
      orderGroup: { updateMany: jest.fn(async () => ({ count: 1 })) },
      paymentTransaction: { upsert: jest.fn().mockRejectedValue(new Error('ledger down')) },
    };
    const prisma: any = {
      orderGroup: {
        findUnique: jest.fn(async () => ({
          id: 1, groupNo: 'G1', status: 1, finalAmount: 100, userId: 3, payTradeNo: null as string | null,
        })),
      },
      order: {
        findMany: jest.fn(async () => [{ id: 9, finalAmount: 100, status: 1, deliveryType: 1 }]),
      },
      $transaction: jest.fn(async (fn: any) => fn(tx)),
    };
    const res = await svcWith(prisma).settleWxTransaction({
      out_trade_no: 'G1',
      transaction_id: 'TG1',
      trade_state: 'SUCCESS',
      amount: { total: 100 },
    });
    expect(res.status).toBe(500);
    expect(res.body.message).toBe('group settle tx failed');
    expect(prisma.orderGroup.updateMany).toBeUndefined();
  });
});
