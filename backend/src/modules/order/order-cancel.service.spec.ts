/**
 * 组合单取消的微信关单防线单测（纯逻辑，不连数据库/微信）。
 *
 * 背景：组合单用组号拉起微信预支付（payment.createJsapiGroup）。旧版 cancelGroup /
 * autoCancelExpiredGroups 只改本地状态，微信预支付单永不关闭 → 组已取消顾客仍能付款，
 * 回调只能落账 + 人工退。这里钉死：
 *  1. 进本地取消事务之前必须 closeWxOrder(groupNo)
 *  2. closed/absent → 继续本地取消
 *  3. paid → 先 queryAndSettle 补账，再抛「已付款」，绝不做本地取消
 *  4. skip → 抛「支付状态确认失败」，绝不做本地取消
 *  5. autoCancelExpiredGroups 撞到「已付款」静默跳过，不误记失败日志、也不取消
 */
import { OrderCancelService } from './order-cancel.service';

function makeSvc() {
  const tx: any = {
    orderGroup: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    orderItem: { findMany: jest.fn().mockResolvedValue([{ productId: 1, qty: 1 }]) },
    order: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    freeCup: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    orderStatusLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma: any = {
    orderGroup: { findUnique: jest.fn(), updateMany: jest.fn() },
    order: { count: jest.fn().mockResolvedValue(0) },
    $transaction: jest.fn(async (fn: any) => fn(tx)),
  };
  const payment: any = {
    closeWxOrder: jest.fn().mockResolvedValue('closed'),
    queryAndSettle: jest.fn().mockResolvedValue('not-paid'),
  };
  const stock: any = { restoreAllInTx: jest.fn().mockResolvedValue(undefined) };
  const svc = new OrderCancelService(prisma, payment, stock);
  return { svc, prisma, payment, stock, tx };
}

const group = {
  id: 7,
  userId: 3,
  status: 1,
  groupNo: 'G7',
  createdAt: new Date(),
  orders: [
    { id: 11, status: 1, freeCupCount: 0 },
    { id: 12, status: 1, freeCupCount: 0 },
  ],
};

describe('cancelGroup：先关微信组预支付单，再本地取消', () => {
  it('closed → 按组号关单后，正常取消全组', async () => {
    const { svc, prisma, payment, tx } = makeSvc();
    prisma.orderGroup.findUnique.mockResolvedValue(group);
    payment.closeWxOrder.mockResolvedValue('closed');
    await expect(svc.cancelGroup(3, 7)).resolves.toEqual({ ok: true });
    expect(payment.closeWxOrder).toHaveBeenCalledWith('G7');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.order.updateMany).toHaveBeenCalledTimes(2);
  });

  it('absent（未配置支付/预支付单不存在）→ 也允许本地取消', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.orderGroup.findUnique.mockResolvedValue(group);
    payment.closeWxOrder.mockResolvedValue('absent');
    await expect(svc.cancelGroup(3, 7)).resolves.toEqual({ ok: true });
    expect(payment.closeWxOrder).toHaveBeenCalledWith('G7');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('paid → 先主动查单补账，再拒绝取消；绝不改本地状态', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.orderGroup.findUnique.mockResolvedValue(group);
    payment.closeWxOrder.mockResolvedValue('paid');
    payment.queryAndSettle.mockResolvedValue('settled');
    await expect(svc.cancelGroup(3, 7)).rejects.toThrow('已付款');
    expect(payment.queryAndSettle).toHaveBeenCalledWith('G7');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('skip（关单接口异常不可信）→ 拒绝取消，不查单也不改本地状态', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.orderGroup.findUnique.mockResolvedValue(group);
    payment.closeWxOrder.mockResolvedValue('skip');
    await expect(svc.cancelGroup(3, 7)).rejects.toThrow('支付状态确认失败');
    expect(payment.queryAndSettle).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('组内已有付款子单 → 先按“已付款”拒绝，不去关微信单', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.orderGroup.findUnique.mockResolvedValue({
      ...group,
      orders: [{ id: 11, status: 2, freeCupCount: 0 }, { id: 12, status: 1, freeCupCount: 0 }],
    });
    await expect(svc.cancelGroup(3, 7)).rejects.toThrow('已付款');
    expect(payment.closeWxOrder).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('cancelGroup：历史 status=10 子单不阻塞整组取消', () => {
  const dirty = {
    ...group,
    orders: [
      { id: 11, status: 10, freeCupCount: 0 }, // 历史脏数据：曾被单独取消
      { id: 12, status: 1, freeCupCount: 0 },
    ],
  };

  it('10 子单 + 1 子单 → 不抛，只取消 1 子单，10 子单不重复回补', async () => {
    const { svc, prisma, payment, tx, stock } = makeSvc();
    prisma.orderGroup.findUnique.mockResolvedValue(dirty);
    payment.closeWxOrder.mockResolvedValue('closed');

    await expect(svc.cancelGroup(3, 7)).resolves.toEqual({ ok: true });
    expect(payment.closeWxOrder).toHaveBeenCalledWith('G7');
    // 只有 status=1 的那张被子单被取消
    expect(tx.order.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.order.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 12, status: 1 }, data: { status: 10 } });
    // 只回补 12 的库存：给已取消的 11 再补一次就是凭空多货 → 超卖
    expect(tx.orderItem.findMany).toHaveBeenCalledTimes(1);
    expect(tx.orderItem.findMany).toHaveBeenCalledWith({ where: { orderId: 12 }, select: { productId: true, qty: true, stockDeducted: true } });
    expect(stock.restoreAllInTx).toHaveBeenCalledTimes(1);
    expect(stock.restoreAllInTx.mock.calls[0][0]).toBe(tx);
    expect(stock.restoreAllInTx.mock.calls[0][3]).toBe(12); // order.id
  });

  it('守卫只看 2/8：子单 10 + 2 → 仍抛「已付款」', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.orderGroup.findUnique.mockResolvedValue({
      ...group,
      orders: [
        { id: 11, status: 10, freeCupCount: 0 },
        { id: 12, status: 2, freeCupCount: 0 },
      ],
    });
    await expect(svc.cancelGroup(3, 7)).rejects.toThrow('已付款');
    expect(payment.closeWxOrder).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('autoCancelExpiredGroups：支付竞态静默跳过', () => {
  it('组内已有付款子单 → 跳过并返回 0', async () => {
    const { svc, prisma } = makeSvc();
    prisma.orderGroup.findMany = jest.fn().mockResolvedValue([group]);
    prisma.order.count.mockResolvedValue(1);
    const spy = jest.spyOn(svc, 'cancelGroup');
    await expect(svc.autoCancelExpiredGroups()).resolves.toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });

  it('组内有历史 10 子单不被挡住：paidSub 只数 2/8，有 10 照样自动取消', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.orderGroup.findMany = jest.fn().mockResolvedValue([group]);
    // 新口径：status in [2,8] → 组里只有 10 子单时命中 0，不该像旧 `not: 1` 那样恒为 1
    prisma.order.count.mockResolvedValue(0);
    prisma.orderGroup.findUnique.mockResolvedValue({
      ...group,
      orders: [{ id: 11, status: 10, freeCupCount: 0 }, { id: 12, status: 1, freeCupCount: 0 }],
    });
    payment.closeWxOrder.mockResolvedValue('closed');

    await expect(svc.autoCancelExpiredGroups()).resolves.toBe(1);
    // 统计条件写死为 in [2,8]（不是 not 1）
    expect(prisma.order.count).toHaveBeenCalledWith({ where: { groupId: 7, status: { in: [2, 8] } } });
    expect(payment.closeWxOrder).toHaveBeenCalledWith('G7');
  });

  it('超时组关单拿到 paid → cancelGroup 抛「已付款」，任务静默跳过而非记失败', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.orderGroup.findMany = jest.fn().mockResolvedValue([group]);
    prisma.order.count.mockResolvedValue(0);
    prisma.orderGroup.findUnique.mockResolvedValue(group);
    payment.closeWxOrder.mockResolvedValue('paid');
    payment.queryAndSettle.mockResolvedValue('settled');
    await expect(svc.autoCancelExpiredGroups()).resolves.toBe(0);
    expect(payment.closeWxOrder).toHaveBeenCalledWith('G7');
    expect(payment.queryAndSettle).toHaveBeenCalledWith('G7');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('cancelByAdmin：后台取消待付款单', () => {
  it('待付款单 → 走单事务取消，日志记 operatorType=3 与取消原因', async () => {
    const { svc, prisma, payment, tx } = makeSvc();
    prisma.order.findUnique = jest.fn().mockResolvedValue({
      id: 21, status: 1, groupId: null, orderNo: 'O21', freeCupCount: 0,
    });
    payment.closeWxOrder.mockResolvedValue('closed');

    await expect(svc.cancelByAdmin(3, 21, '顾客走了')).resolves.toEqual({ ok: true });

    expect(payment.closeWxOrder).toHaveBeenCalledWith('O21');
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 21, status: 1 }, data: expect.objectContaining({ status: 10 }) }),
    );
    expect(tx.orderStatusLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ operatorType: 3, note: '顾客走了' }) }),
    );
  });

  it('已付款单 → 拒绝，不关微信单、不进事务', async () => {
    const { svc, prisma, payment } = makeSvc();
    prisma.order.findUnique = jest.fn().mockResolvedValue({
      id: 21, status: 2, groupId: null, orderNo: 'O21', freeCupCount: 0,
    });
    await expect(svc.cancelByAdmin(3, 21)).rejects.toThrow('只有待付款订单');
    expect(payment.closeWxOrder).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('取消回补：预约明细（stockDeducted=0）不回补库存', () => {
  it('同一单里只回补到店明细，预约明细跳过', async () => {
    const { svc, prisma, payment, tx, stock } = makeSvc();
    prisma.orderGroup.findUnique.mockResolvedValue({
      ...group,
      orders: [{ id: 11, status: 1, freeCupCount: 0 }],
    });
    payment.closeWxOrder.mockResolvedValue('closed');
    tx.orderItem.findMany.mockResolvedValue([
      { productId: 1, qty: 1, stockDeducted: 0 }, // 预约，没扣
      { productId: 2, qty: 2, stockDeducted: 1 }, // 到店，扣了
    ]);

    await expect(svc.cancelGroup(3, 7)).resolves.toEqual({ ok: true });

    expect(stock.restoreAllInTx).toHaveBeenCalledTimes(1);
    expect(stock.restoreAllInTx.mock.calls[0][1]).toEqual([
      { productId: 2, qty: 2, stockDeducted: 1 },
    ]);
  });
});
