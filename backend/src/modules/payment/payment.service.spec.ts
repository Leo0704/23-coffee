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

  it('组子单被单独支付（orderNo 非 G、带 groupId）→ 只记流水 + 提醒，绝不翻转子单状态', async () => {
    const prisma: any = {
      order: {
        findUnique: jest.fn(async () => ({ ...paidOrder, groupId: 5 })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      paymentTransaction: { upsert: jest.fn(async () => ({ id: 1 })), findUnique: jest.fn(async (): Promise<any> => null) },
      orderStatusLog: { findFirst: jest.fn(async (): Promise<any> => null), create: jest.fn(async () => ({ id: 1 })) },
      user: { findFirst: jest.fn(async (): Promise<any> => null) },
      notification: { create: jest.fn(async () => ({ id: 1 })) },
      // 组子单不该进「抢状态改已付款」那个事务，进了就说明它被当普通单入账
      $transaction: jest.fn(async (fn: any) => fn({})),
    };
    const res = await svcWith(prisma).settleWxTransaction({
      out_trade_no: 'O1',
      transaction_id: 'T-SUB',
      trade_state: 'SUCCESS',
      amount: { total: 100 },
    });

    // 应答微信成功（否则微信会无限重投这道必被拦的回调）
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ code: 'SUCCESS' });
    // 钱真收了：流水如实落账，且打了「异常到账」提醒
    expect(prisma.paymentTransaction.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.orderStatusLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.orderStatusLog.create.mock.calls[0][0].data.note).toBe('payment-exception-alert');
    // 子单状态/payMethod/payTime 一概不碰（组是唯一状态源）
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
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

/**
 * 晚到款（订单已取消/组已取消后微信付款才到）的补记：钱要留下支付事实，统计才看得见。
 * 这里只测写库入参，不碰真实 DB；流水/异常到账提醒的幂等语义未变，不创建任何退款记录。
 */
describe('晚到款补记支付事实', () => {
  function journalSvc(prisma: any) {
    return new PaymentService(prisma, {} as any, {} as any, {} as any) as any;
  }

  function basePrisma(over: any = {}) {
    return {
      paymentTransaction: { upsert: jest.fn(async () => ({ id: 1 })) },
      order: { findFirst: jest.fn(async () => ({ id: 11 })), updateMany: jest.fn(async () => ({ count: 1 })) },
      orderGroup: { updateMany: jest.fn(async () => ({ count: 1 })) },
      orderStatusLog: { findFirst: jest.fn(async (): Promise<any> => null), create: jest.fn(async () => ({ id: 1 })) },
      user: { findFirst: jest.fn(async (): Promise<any> => null) },
      notification: { create: jest.fn(async () => ({ id: 1 })) },
      ...over,
    };
  }

  it('组子单晚到款（带 groupId）：不写子单支付事实，只落流水 + 提醒', async () => {
    const prisma = basePrisma();
    const order: any = {
      id: 11, orderNo: 'O11', userId: 3, groupId: 5, status: 1, finalAmount: 3000,
      payTradeNo: null, payTime: null, payMethod: null,
    };

    await journalSvc(prisma).journalUnexpectedPayment(order, 'T9', 3000, '组合单子单收到单独付款');

    // 子单的 payTradeNo/paidAmount/payTime/payMethod 一条都不写：付款事实归组
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(prisma.paymentTransaction.upsert).toHaveBeenCalledTimes(1);
    const ledger = prisma.paymentTransaction.upsert.mock.calls[0][0];
    expect(ledger.create).toMatchObject({ orderId: 11, type: 1, amount: 3000, tradeNo: 'T9', status: 2 });
    // 店主仍会收到异常到账提醒（但不含任何退款字样）
    expect(prisma.orderStatusLog.create).toHaveBeenCalledTimes(1);
  });

  it('单订单晚到款（从未支付过）：补 payTradeNo/paidAmount/payTime/payMethod=1', async () => {
    const prisma = basePrisma();
    const order: any = { id: 7, orderNo: 'O1', userId: 3, status: 10, finalAmount: 3000, payTradeNo: null, payTime: null, payMethod: null };
    await journalSvc(prisma).journalUnexpectedPayment(order, 'T1', 3000, '订单已取消仍收到付款');

    expect(prisma.order.updateMany).toHaveBeenCalledTimes(1);
    const arg = prisma.order.updateMany.mock.calls[0][0];
    expect(arg.where).toEqual({ id: 7, payTradeNo: null });
    expect(arg.data).toMatchObject({ payTradeNo: 'T1', paidAmount: 3000, payMethod: 1 });
    expect(arg.data.payTime).toBeInstanceOf(Date);
  });

  it('已付现金单（status 10、有 payTime、payMethod=9）晚到微信款：不改写订单支付事实，流水/提醒照旧', async () => {
    const prisma = basePrisma();
    const old = new Date('2025-01-02T03:04:05Z');
    const order: any = { id: 7, orderNo: 'O1', userId: 3, status: 10, finalAmount: 3000, payTradeNo: null, payTime: old, payMethod: 9 };
    await journalSvc(prisma).journalUnexpectedPayment(order, 'T2', 3000, '订单已付清后另有到账');

    // 现金单的历史支付记录（时间/方式/金额）一概不碰
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    // 钱还是要落账、还是要提醒店主核对
    expect(prisma.paymentTransaction.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.orderStatusLog.create).toHaveBeenCalledTimes(1);
  });

  it('组合单晚到款：只补从未付过的子单（含 payMethod=1），已付子单不动', async () => {
    const paidAt = new Date('2025-02-03T00:00:00Z');
    const subs: any[] = [
      { id: 11, finalAmount: 3000, payTime: null, payTradeNo: null },
      { id: 12, finalAmount: 2800, payTime: paidAt, payTradeNo: null },
      { id: 13, finalAmount: 1000, payTime: new Date('2025-01-01'), payTradeNo: 'OLD-TRADE' },
    ];
    const prisma = basePrisma({
      order: {
        findMany: jest.fn(async () => subs),
        findFirst: jest.fn(async () => ({ id: 11 })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
    });
    const g: any = { id: 5, groupNo: 'G1', userId: 3, status: 10, finalAmount: 6800, payTradeNo: null };

    await journalSvc(prisma).journalUnexpectedPaymentGroup(prisma, g, 'TG1', '组合单已取消仍收到付款');

    // 组头照旧补支付事实（微信）
    expect(prisma.orderGroup.updateMany).toHaveBeenCalledWith({
      where: { id: 5, payTradeNo: null },
      data: expect.objectContaining({ payTime: expect.any(Date), payTradeNo: 'TG1', paidAmount: 6800, payMethod: 1 }),
    });
    // 只动 11（从没付过）；12 有 payTime、13 有单号，都保留原支付事实
    expect(prisma.order.updateMany).toHaveBeenCalledTimes(1);
    const arg = prisma.order.updateMany.mock.calls[0][0];
    expect(arg.where).toEqual({ id: 11, payTradeNo: null });
    expect(arg.data).toMatchObject({ payTradeNo: 'TG1', paidAmount: 3000, payMethod: 1 });
    expect(arg.data.payTime).toBeInstanceOf(Date);
    // 仍只有一条组级流水，挂在首张子单上
    expect(prisma.paymentTransaction.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.paymentTransaction.upsert.mock.calls[0][0].create.orderId).toBe(11);
    expect(prisma.paymentTransaction.upsert.mock.calls[0][0].create.amount).toBe(6800);
  });
});

/**
 * 组回调重投 + 充值补单：这两个兜底是本次审核新增的闭环修复。
 */
describe('组回调重投 / 充值主动查单', () => {
  function svcWith(prisma: any) {
    const queue: any = { enqueueMaterialDeduct: jest.fn().mockResolvedValue(undefined), enqueueNotify: jest.fn() };
    const membership: any = { onOrderPaid: jest.fn().mockResolvedValue(undefined) };
    return { svc: new PaymentService(prisma, {} as any, queue, membership) as any, queue, membership };
  }

  it('组已付款但仍有子单待付款：同笔回调重投要补激活，不能直接短路', async () => {
    const prisma: any = {
      orderGroup: {
        findUnique: jest.fn(async () => ({
          id: 1, groupNo: 'G1', status: 2, finalAmount: 100, userId: 3, payTradeNo: 'TG1',
        })),
      },
      order: {
        findMany: jest.fn(async () => [{ id: 9, finalAmount: 100, status: 1, deliveryType: 1 }]),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      orderStatusLog: { findFirst: jest.fn(async (): Promise<any> => null), create: jest.fn(async () => ({})) },
      paymentTransaction: { findUnique: jest.fn(async (): Promise<any> => ({ id: 1 })), upsert: jest.fn() },
    };
    const { svc, queue, membership } = svcWith(prisma);

    const res = await svc.settleWxTransaction({
      out_trade_no: 'G1', transaction_id: 'TG1', trade_state: 'SUCCESS', amount: { total: 100 },
    });

    expect(res.status).toBe(200);
    expect(prisma.order.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.order.updateMany.mock.calls[0][0].where).toEqual({ id: 9, status: 1 });
    expect(prisma.orderStatusLog.create).toHaveBeenCalledTimes(1);
    expect(queue.enqueueMaterialDeduct).toHaveBeenCalledWith(9);
    expect(membership.onOrderPaid).toHaveBeenCalledWith(9);
    expect(queue.enqueueNotify).toHaveBeenCalledWith({ type: 'order-paid', orderId: 9 });
  });

  it('充值待付单主动查单：查到已付就补账', async () => {
    const prisma: any = {
      rechargeOrder: { findMany: jest.fn(async () => [{ rechargeNo: 'R1' }, { rechargeNo: 'R2' }]) },
    };
    const { svc } = svcWith(prisma);
    const spy = jest.spyOn(svc, 'queryAndSettle')
      .mockResolvedValueOnce('settled')
      .mockResolvedValueOnce('not-paid');

    const n = await svc.reconcilePendingRecharges();

    expect(spy).toHaveBeenNthCalledWith(1, 'R1');
    expect(spy).toHaveBeenNthCalledWith(2, 'R2');
    expect(n).toBe(1);
  });
});
