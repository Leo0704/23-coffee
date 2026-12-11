/**
 * 组合单支付防线单测（纯逻辑，不连数据库/微信）。
 *
 * 钉死四件事：
 *  1. 组合单子单不能单独走微信/余额支付（否则组仍待付款、组回调金额对不上 → 整组异常到账）
 *  2. 微信组支付前：待付子单必须存在且合计=组应付
 *  3. 余额组支付：子单状态翻转失败必须抛错回滚，不能 skip 留下「组已付、子单待付」的孤儿单
 *  4. 合计一致时正常路径不被拦（防止防线误伤）
 */
import { OrderPayService } from './order-pay.service';
import { BizError, ErrorCode } from '../../common';

function makeSvc() {
  const tx: any = {
    orderGroup: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    order: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    orderStatusLog: { create: jest.fn().mockResolvedValue({}) },
    paymentTransaction: { upsert: jest.fn().mockResolvedValue({}) },
  };
  const prisma: any = {
    order: { findUnique: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    orderGroup: { findUnique: jest.fn(), updateMany: jest.fn() },
    orderStatusLog: { create: jest.fn().mockResolvedValue({}) },
    user: { findUnique: jest.fn() },
    $transaction: jest.fn(async (fn: any) => fn(tx)),
  };
  const payment: any = {
    createJsapiOrder: jest.fn().mockResolvedValue({ payParams: { package: 'prepay_id=x' } }),
    createJsapiGroup: jest.fn().mockResolvedValue({ payParams: { package: 'prepay_id=g' } }),
    closeWxOrder: jest.fn().mockResolvedValue('closed'),
    queryAndSettle: jest.fn().mockResolvedValue('not-paid'),
  };
  const membership: any = { deductBalance: jest.fn().mockResolvedValue(undefined), onOrderPaid: jest.fn().mockResolvedValue(undefined) };
  const queue: any = { enqueueNotify: jest.fn() };
  const svc = new OrderPayService(prisma, payment, membership, queue);
  return { svc, prisma, payment, membership, queue, tx };
}

const subOrder = { id: 5, userId: 1, groupId: 99, status: 1, finalAmount: 1200, orderNo: 'O5', deliveryType: 1 };
const group = { id: 7, userId: 1, status: 1, groupNo: 'G7', finalAmount: 3000 };

describe('单订单支付：组合单子单必须整组支付', () => {
  it('pay 直接拒绝子单，不拉微信预支付', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.order.findUnique.mockResolvedValue(subOrder);
    await expect(svc.pay(1, 5)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
      message: expect.stringContaining('组合单需整组支付'),
    });
    expect(payment.createJsapiOrder).not.toHaveBeenCalled();
  });

  it('payWithBalance 直接拒绝子单，不扣余额', async () => {
    const { svc, prisma, membership } = makeSvc();
    prisma.order.findUnique.mockResolvedValue(subOrder);
    await expect(svc.payWithBalance(1, 5)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
      message: expect.stringContaining('组合单需整组支付'),
    });
    expect(membership.deductBalance).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('payGroup：待付子单合计必须=组应付', () => {
  it('子单合计小于组应付 → 拒绝，不拉预支付', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.orderGroup.findUnique.mockResolvedValue(group);
    prisma.order.findMany.mockResolvedValue([{ finalAmount: 1000 }, { finalAmount: 1000 }]);
    await expect(svc.payGroup(1, 7)).rejects.toMatchObject({
      code: ErrorCode.ORDER_STATUS_INVALID,
      message: '订单状态已变化，请刷新后重试',
    });
    expect(payment.createJsapiGroup).not.toHaveBeenCalled();
  });

  it('没有待付子单 → 拒绝（不能对空组收整组金额）', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.orderGroup.findUnique.mockResolvedValue(group);
    prisma.order.findMany.mockResolvedValue([]);
    await expect(svc.payGroup(1, 7)).rejects.toMatchObject({ code: ErrorCode.ORDER_STATUS_INVALID });
    expect(payment.createJsapiGroup).not.toHaveBeenCalled();
  });

  it('合计一致 → 正常拉起组预支付', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.orderGroup.findUnique.mockResolvedValue(group);
    prisma.order.findMany.mockResolvedValue([{ finalAmount: 1800 }, { finalAmount: 1200 }]);
    prisma.user.findUnique.mockResolvedValue({ openid: 'openid-1' });
    const r = await svc.payGroup(1, 7);
    expect(payment.createJsapiGroup).toHaveBeenCalledWith(7, 'openid-1');
    expect(r).toMatchObject({ groupId: 7 });
  });

  it('0 元组合单：直接整组激活自救（不碰微信，但组状态从待付翻已付）', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.orderGroup.findUnique.mockResolvedValue({ ...group, finalAmount: 0 });
    prisma.order.findMany.mockResolvedValue([{ id: 11, finalAmount: 0, deliveryType: 1 }]);
    prisma.orderGroup.updateMany.mockResolvedValue({ count: 1 });
    prisma.order.updateMany.mockResolvedValue({ count: 1 });
    const r = await svc.payGroup(1, 7);
    expect(r.payParams).toBeNull();
    expect(payment.createJsapiGroup).not.toHaveBeenCalled();
    expect(prisma.orderGroup.updateMany).toHaveBeenCalled(); // activateGroupAsPaid 已执行
  });
});

describe('payGroupWithBalance：子单翻转失败必须整单事务回滚', () => {
  const orders = [
    { id: 11, finalAmount: 1800, deliveryType: 1 },
    { id: 12, finalAmount: 1200, deliveryType: 2 },
  ];

  function prepare() {
    const ctx = makeSvc();
    ctx.prisma.orderGroup.findUnique.mockResolvedValue(group);
    ctx.prisma.order.findMany.mockResolvedValue(orders);
    ctx.prisma.user.findUnique.mockResolvedValue({ balance: 10000 });
    return ctx;
  }

  it('某子单 updateMany 命中 0 行 → 抛错（不再 continue 留孤儿单），且不写组流水', async () => {
    const { svc, tx, membership } = prepare();
    tx.order.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    await expect(svc.payGroupWithBalance(1, 7)).rejects.toMatchObject({
      code: ErrorCode.ORDER_STATUS_INVALID,
      message: '订单状态已变化，请刷新后重试',
    });
    expect(membership.deductBalance).toHaveBeenCalledTimes(1);
    expect(tx.paymentTransaction.upsert).not.toHaveBeenCalled();
    expect(tx.orderStatusLog.create).toHaveBeenCalledTimes(1);
  });

  it('全部子单翻转成功 → 正常扣款、写组流水、跑副作用', async () => {
    const { svc, tx, membership, queue } = prepare();
    await expect(svc.payGroupWithBalance(1, 7)).resolves.toEqual({ ok: true, groupId: 7 });
    expect(tx.order.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.orderStatusLog.create).toHaveBeenCalledTimes(2);
    expect(tx.paymentTransaction.upsert).toHaveBeenCalledTimes(1);
    expect(membership.onOrderPaid).toHaveBeenCalledTimes(2);
    expect(queue.enqueueNotify).toHaveBeenCalledTimes(2);
  });

  it('合计对不上 → 不扣余额、不开事务', async () => {
    const { svc, prisma, membership } = prepare();
    prisma.order.findMany.mockResolvedValue([{ id: 11, finalAmount: 1000 }]);
    await expect(svc.payGroupWithBalance(1, 7)).rejects.toMatchObject({
      code: ErrorCode.ORDER_STATUS_INVALID,
      message: '订单状态已变化，请刷新后重试',
    });
    expect(membership.deductBalance).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('余额支付前关微信预支付单 + 过期拦截', () => {
  const single: any = { id: 5, userId: 1, groupId: null, status: 1, finalAmount: 1200, orderNo: 'O5', deliveryType: 1, createdAt: new Date() };

  function prepareSingle() {
    const ctx = makeSvc();
    ctx.prisma.order.findUnique.mockResolvedValue({ ...single });
    ctx.prisma.user.findUnique.mockResolvedValue({ balance: 10000, openid: 'openid-1' });
    return ctx;
  }

  it('微信已付（closeWxOrder=paid）：先查单补账，拒绝余额支付且不扣余额', async () => {
    const { svc, prisma, payment, membership } = prepareSingle();
    payment.closeWxOrder.mockResolvedValue('paid');
    await expect(svc.payWithBalance(1, 5)).rejects.toMatchObject({ message: expect.stringContaining('订单已支付') });
    expect(payment.queryAndSettle).toHaveBeenCalledWith('O5');
    expect(membership.deductBalance).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('微信预支付已关（closed）：正常走余额支付', async () => {
    const { svc, payment, membership } = prepareSingle();
    await expect(svc.payWithBalance(1, 5)).resolves.toEqual({ ok: true, orderId: 5 });
    expect(payment.closeWxOrder).toHaveBeenCalledWith('O5');
    expect(membership.deductBalance).toHaveBeenCalled();
  });

  it('关单状态不可信（skip）：拒绝余额支付', async () => {
    const { svc, payment, membership } = prepareSingle();
    payment.closeWxOrder.mockResolvedValue('skip');
    await expect(svc.payWithBalance(1, 5)).rejects.toMatchObject({ message: expect.stringContaining('支付状态确认失败') });
    expect(membership.deductBalance).not.toHaveBeenCalled();
  });

  it('订单已过期（>15 分钟）：微信/余额入口都拒，不拉预支付、不扣余额', async () => {
    const { svc, prisma, payment, membership } = prepareSingle();
    prisma.order.findUnique.mockResolvedValue({ ...single, createdAt: new Date(Date.now() - 16 * 60 * 1000) });
    await expect(svc.payWithBalance(1, 5)).rejects.toMatchObject({
      code: ErrorCode.ORDER_STATUS_INVALID,
      message: expect.stringContaining('已过期'),
    });
    await expect(svc.pay(1, 5)).rejects.toMatchObject({ message: expect.stringContaining('已过期') });
    expect(payment.createJsapiOrder).not.toHaveBeenCalled();
    expect(payment.closeWxOrder).not.toHaveBeenCalled();
    expect(membership.deductBalance).not.toHaveBeenCalled();
  });
});

describe('BizError 冒烟', () => {
  it('抛出的确实是 BizError（有统一错误码，前端能识别）', async () => {
    const { svc, prisma } = makeSvc();
    prisma.order.findUnique.mockResolvedValue(subOrder);
    await expect(svc.pay(1, 5)).rejects.toBeInstanceOf(BizError);
  });
});
