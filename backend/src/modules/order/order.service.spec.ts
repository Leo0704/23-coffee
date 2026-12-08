/**
 * 状态流转（changeStatus）的组边界单测：纯逻辑，不连数据库。
 *
 * 架构决定「组唯一状态源」：OrderGroup.status 是付款/取消的唯一事实来源，
 * Order.status 对组子单只表示履约进度。这里的断言钉死：
 *  1. 组子单 2→8（履约完成）允许 —— 店主标记完成仍要能走
 *  2. 组子单 1→2 / 2→10 拒绝 —— 不能单独翻转付款/取消，否则组永远收不了口
 *  3. 单订单（无 groupId）行为不变：2→8 允许，2→10 仍被白名单拒绝
 * 拒绝必须发生在写库之前：既不进事务、也不发完成通知。
 */
import { OrderService } from './order.service';

const SHOP_ID = 1;
const OWNER_ID = 3;

function makeSvc(order: any) {
  const tx: any = {
    order: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    orderStatusLog: { create: jest.fn().mockResolvedValue({ id: 1 }) },
  };
  const prisma: any = {
    order: { findUnique: jest.fn().mockResolvedValue(order) },
    shop: { findUnique: jest.fn().mockResolvedValue({ id: SHOP_ID, bakerId: OWNER_ID }) },
    user: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn(async (fn: any) => fn(tx)),
  };
  const queue: any = { enqueueNotify: jest.fn() };
  const svc = new OrderService(prisma, {} as any, queue, {} as any, {} as any, {} as any);
  return { svc, prisma, tx, queue };
}

const subOrder = { id: 11, orderNo: 'O11', shopId: SHOP_ID, groupId: 5, status: 2 };
const plainOrder = { id: 12, orderNo: 'O12', shopId: SHOP_ID, groupId: null as any, status: 2 };

describe('changeStatus：组子单只能走履约跃迁（2→8）', () => {
  it('组子单 2→8：允许，写状态 + 状态日志 + 发完成通知', async () => {
    const { svc, prisma, tx, queue } = makeSvc({ ...subOrder });

    await expect(svc.changeStatus(OWNER_ID, 11, 8)).resolves.toEqual({ ok: true });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: { id: 11, status: 2 },
      data: { status: 8, completedAt: expect.any(Date) },
    });
    expect(tx.orderStatusLog.create).toHaveBeenCalledTimes(1);
    expect(queue.enqueueNotify).toHaveBeenCalledWith({ type: 'order-completed', orderId: 11 });
  });

  it('组子单 1→2：拒绝（付款只认整组），且不碰数据库', async () => {
    const { svc, prisma, queue } = makeSvc({ ...subOrder, status: 1 });

    await expect(svc.changeStatus(OWNER_ID, 11, 2)).rejects.toThrow('组合单子单支付/取消由整组统一管理');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(queue.enqueueNotify).not.toHaveBeenCalled();
  });

  it('组子单 2→10：拒绝（取消只认整组），且不碰数据库', async () => {
    const { svc, prisma, queue } = makeSvc({ ...subOrder, status: 2 });

    await expect(svc.changeStatus(OWNER_ID, 11, 10)).rejects.toThrow('组合单子单支付/取消由整组统一管理');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(queue.enqueueNotify).not.toHaveBeenCalled();
  });

  it('单订单 2→8：行为不变，照旧允许', async () => {
    const { svc, tx } = makeSvc({ ...plainOrder });

    await expect(svc.changeStatus(OWNER_ID, 12, 8)).resolves.toEqual({ ok: true });
    expect(tx.order.updateMany).toHaveBeenCalledTimes(1);
  });

  it('单订单 2→10：仍被白名单拒绝（组守卫不背这个锅）', async () => {
    const { svc, prisma } = makeSvc({ ...plainOrder, status: 2 });

    await expect(svc.changeStatus(OWNER_ID, 12, 10)).rejects.toThrow();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
