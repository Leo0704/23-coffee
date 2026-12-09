/**
 * 紧急关单（closeDay）对组合单的处理单测（纯逻辑，不连数据库/微信）。
 *
 * 背景：closeDay 会把该日 status=1 的订单逐张取消。组合单子单的微信预支付单挂在**组号**上，
 * 拿子单 orderNo 去 closeorder 线上必然 ORDER_NOT_EXIST → canCancelUnpaid 判成“可以取消”，
 * 于是只取消掉组里几张子单，组仍停在待付款：库存/免费杯挂着、顾客还能继续付。
 * 这里钉死：
 *  - 组子单绝不逐张走 canCancelUnpaid / cancelUnpaidAtomically
 *  - 该日有 status=1 子单的组，按组调 cancelGroup(userId, groupId)
 *  - cancelGroup 拒绝（已付款/状态）或真异常：只记日志、保持现状，不退化成逐张取消
 *  - 组已付款（status≠1）：完全不碰，不误取消
 *  - emergency-close 通知照旧逐单发（含组子单），不重复发
 */
import { ShopService } from './shop.service';
import { ErrorCode } from '../../common/enums/error-code.enum';

function makeSvc() {
  const prisma: any = {
    shop: { findUnique: jest.fn().mockResolvedValue({ id: 1, bakerId: 3 }) },
    order: { findMany: jest.fn().mockResolvedValue([]) },
    orderGroup: { findUnique: jest.fn() },
    shopCapacityDaily: {
      upsert: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const queue: any = { enqueueNotify: jest.fn() };
  const orders: any = {
    canCancelUnpaid: jest.fn().mockResolvedValue(true),
    cancelUnpaidAtomically: jest.fn().mockResolvedValue(true),
    cancelGroup: jest.fn().mockResolvedValue({ ok: true }),
  };
  const svc = new ShopService(prisma, {} as any, queue, orders);
  return { svc, prisma, queue, orders };
}

const o = (id: number, patch: any = {}) => ({ id, userId: 9, status: 1, groupId: null, items: [], ...patch });

describe('closeDay：组合单子单按组取消，不逐张取消', () => {
  it('普通单逐张取消；组子单不逐张取消，改调 cancelGroup；通知仍逐单发', async () => {
    const { svc, prisma, queue, orders } = makeSvc();
    prisma.order.findMany.mockResolvedValue([
      o(1), // 普通待付
      o(2, { groupId: 5 }), // 组 5 的子单，待付
      o(3, { status: 2 }), // 已付普通单：只发通知
    ]);
    prisma.orderGroup.findUnique.mockResolvedValue({ id: 5, userId: 9, status: 1 });

    const r = await svc.closeDay(3, 1, { date: '2026-12-10', reason: '设备故障' });

    // 只有普通单走逐张取消
    expect(orders.canCancelUnpaid).toHaveBeenCalledTimes(1);
    expect(orders.canCancelUnpaid.mock.calls[0][0].id).toBe(1);
    expect(orders.cancelUnpaidAtomically).toHaveBeenCalledTimes(1);
    expect(orders.cancelUnpaidAtomically.mock.calls[0][0].id).toBe(1);
    // 组合单按组取消（组主 userId + 组 id）
    expect(prisma.orderGroup.findUnique).toHaveBeenCalledWith({
      where: { id: 5 }, select: { id: true, userId: true, status: true },
    });
    expect(orders.cancelGroup).toHaveBeenCalledTimes(1);
    expect(orders.cancelGroup).toHaveBeenCalledWith(9, 5, { operatorType: 3, operatorId: 3, note: 'emergency-close' });
    // 通知逐单发（3 张都在），组取消本身不再另发
    expect(queue.enqueueNotify).toHaveBeenCalledTimes(3);
    expect(queue.enqueueNotify.mock.calls.map((c: any) => c[0].orderId)).toEqual([1, 2, 3]);
    expect(queue.enqueueNotify.mock.calls.every((c: any) => c[0].type === 'emergency-close')).toBe(true);
    expect(r).toEqual({ ok: true, affectedOrders: 3, autoCancelled: 2 });
    expect(prisma.shopCapacityDaily.upsert).toHaveBeenCalledTimes(1);
  });

  it('同一组有多张子单 → 只查一次组、只取消一次（不重复调 cancelGroup）', async () => {
    const { svc, prisma, orders } = makeSvc();
    prisma.order.findMany.mockResolvedValue([o(2, { groupId: 5 }), o(4, { groupId: 5 })]);
    prisma.orderGroup.findUnique.mockResolvedValue({ id: 5, userId: 9, status: 1 });

    const r = await svc.closeDay(3, 1, { date: '2026-12-10', reason: 'x' });

    expect(prisma.orderGroup.findUnique).toHaveBeenCalledTimes(1);
    expect(orders.cancelGroup).toHaveBeenCalledTimes(1);
    expect(orders.canCancelUnpaid).not.toHaveBeenCalled();
    expect(orders.cancelUnpaidAtomically).not.toHaveBeenCalled();
    expect(r.autoCancelled).toBe(2);
  });

  it('组内已有已付子单（cancelGroup 抛“已付款”）→ 不退化逐张取消，照发通知，不抛错', async () => {
    const { svc, prisma, queue, orders } = makeSvc();
    prisma.order.findMany.mockResolvedValue([o(2, { groupId: 5 }), o(4, { groupId: 5, status: 2 })]);
    prisma.orderGroup.findUnique.mockResolvedValue({ id: 5, userId: 9, status: 1 });
    orders.cancelGroup.mockRejectedValue(new Error('组合单已付款，不能取消；如有问题请联系店主'));

    const r = await svc.closeDay(3, 1, { date: '2026-12-10', reason: 'x' });

    expect(orders.cancelGroup).toHaveBeenCalledTimes(1);
    expect(orders.canCancelUnpaid).not.toHaveBeenCalled();
    expect(orders.cancelUnpaidAtomically).not.toHaveBeenCalled();
    expect(queue.enqueueNotify).toHaveBeenCalledTimes(2);
    expect(r).toEqual({ ok: true, affectedOrders: 2, autoCancelled: 0 });
  });

  it('组已付款（orderGroup.status≠1）→ 不调 cancelGroup，也不逐张取消该组子单', async () => {
    const { svc, prisma, queue, orders } = makeSvc();
    // 组已付但还残留一张 status=1 的子单（脏数据/竞态），关单不能单独把它取消掉
    prisma.order.findMany.mockResolvedValue([o(2, { groupId: 5 })]);
    prisma.orderGroup.findUnique.mockResolvedValue({ id: 5, userId: 9, status: 2 });

    const r = await svc.closeDay(3, 1, { date: '2026-12-10', reason: 'x' });

    expect(orders.cancelGroup).not.toHaveBeenCalled();
    expect(orders.canCancelUnpaid).not.toHaveBeenCalled();
    expect(orders.cancelUnpaidAtomically).not.toHaveBeenCalled();
    expect(queue.enqueueNotify).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ ok: true, affectedOrders: 1, autoCancelled: 0 });
  });

  it('查组抛错 → 记日志继续，不逐张取消组子单，其他普通单照常取消', async () => {
    const { svc, prisma, orders } = makeSvc();
    prisma.order.findMany.mockResolvedValue([o(1), o(2, { groupId: 5 })]);
    prisma.orderGroup.findUnique.mockRejectedValue(new Error('db down'));

    const r = await svc.closeDay(3, 1, { date: '2026-12-10', reason: 'x' });

    expect(prisma.orderGroup.findUnique).toHaveBeenCalledTimes(1);
    expect(orders.cancelGroup).not.toHaveBeenCalled();
    expect(orders.canCancelUnpaid).toHaveBeenCalledTimes(1);
    expect(orders.cancelUnpaidAtomically).toHaveBeenCalledTimes(1);
    expect(orders.cancelUnpaidAtomically.mock.calls[0][0].id).toBe(1);
    expect(r).toEqual({ ok: true, affectedOrders: 2, autoCancelled: 1 });
  });

  it('组不存在（数据已清）→ 记日志继续，不逐张取消组子单', async () => {
    const { svc, prisma, orders } = makeSvc();
    prisma.order.findMany.mockResolvedValue([o(2, { groupId: 5 })]);
    prisma.orderGroup.findUnique.mockResolvedValue(null);

    const r = await svc.closeDay(3, 1, { date: '2026-12-10', reason: 'x' });

    expect(orders.cancelGroup).not.toHaveBeenCalled();
    expect(orders.canCancelUnpaid).not.toHaveBeenCalled();
    expect(orders.cancelUnpaidAtomically).not.toHaveBeenCalled();
    expect(r).toEqual({ ok: true, affectedOrders: 1, autoCancelled: 0 });
  });

  it('该日没有组合单 → 完全不变的旧行为（不查 orderGroup）', async () => {
    const { svc, prisma, orders } = makeSvc();
    prisma.order.findMany.mockResolvedValue([o(1), o(3, { status: 2 })]);

    const r = await svc.closeDay(3, 1, { date: '2026-12-10', reason: 'x' });

    expect(prisma.orderGroup.findUnique).not.toHaveBeenCalled();
    expect(orders.canCancelUnpaid).toHaveBeenCalledTimes(1);
    expect(orders.cancelUnpaidAtomically).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ ok: true, affectedOrders: 2, autoCancelled: 1 });
  });
});

describe('capacityMonth：整月一次查询', () => {
  it('不再按天 findUnique；整月只查一次，关闭日仍能正确标出', async () => {
    const { svc, prisma } = makeSvc();
    prisma.shopCapacityDaily.findMany.mockResolvedValue([
      { date: new Date(Date.UTC(2030, 0, 20)), closed: 1, maxCapacity: 0 },
    ]);
    const r = await svc.capacityMonth(1, '2030-01');
    expect(r.days).toHaveLength(31);
    expect(prisma.shopCapacityDaily.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.shopCapacityDaily.findUnique).not.toHaveBeenCalled();
    expect(r.days.find((d: any) => d.date === '2030-01-20')?.status).toBe('closed');
  });
});

describe('reopenDay：恢复某日接单（误关的回头路）', () => {
  it('已关闭日期 → 清标记并恢复到不限量', async () => {
    const { svc, prisma } = makeSvc();
    prisma.shopCapacityDaily.findUnique.mockResolvedValue({ id: 1, closed: 1, maxCapacity: 0 });
    const r = await svc.reopenDay(3, 1, '2026-12-10');
    expect(prisma.shopCapacityDaily.update).toHaveBeenCalledWith({
      where: { shopId_date: { shopId: 1, date: new Date(Date.UTC(2026, 11, 10)) } },
      data: { closed: 0, maxCapacity: 999 },
    });
    expect(r).toEqual({ ok: true, changed: true });
  });

  it('没有记录 → 不改数据库，返回 changed:false', async () => {
    const { svc, prisma } = makeSvc();
    prisma.shopCapacityDaily.findUnique.mockResolvedValue(null);
    const r = await svc.reopenDay(3, 1, '2026-12-10');
    expect(prisma.shopCapacityDaily.update).not.toHaveBeenCalled();
    expect(r).toEqual({ ok: true, changed: false });
  });

  it('非店主 → 拒绝', async () => {
    const { svc } = makeSvc();
    await expect(svc.reopenDay(9, 1, '2026-12-10'))
      .rejects.toMatchObject({ code: ErrorCode.PERMISSION_DENIED });
  });

  it('日期格式错 → 拒绝', async () => {
    const { svc } = makeSvc();
    await expect(svc.reopenDay(3, 1, '12/10'))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
  });
});
