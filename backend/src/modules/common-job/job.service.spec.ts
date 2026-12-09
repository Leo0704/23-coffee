/**
 * 纯逻辑单测：每日对账（只读告警）。
 *
 * 覆盖两类不变量：
 *  - OrderGroup.status 是组唯一事实源，组状态与子单状态矛盾时必须告警（group-source-drift）。
 *  - 已取消（status=10）却真实收到微信款的订单，必须进「异常到账」告警（unexpected-payment），
 *    只报不改、不做任何退款动作（小店不做退款功能）。
 *
 * prisma/redis 全部手搓假对象，不连 DB/Redis。
 */
import { JobService } from './job.service';

/**
 * 每日对账：OrderGroup.status 是组的唯一事实源，子单 status 只表示履约进度。
 * 组状态与子单状态互相矛盾（历史脏数据 / 绕过组状态机的写入）必须告警，但**只报不改**。
 */
describe('JobService.reconcileDaily', () => {
  function makeReconcileService(opts: {
    paidGroups?: any[];
    pendingButLeft?: any[];
    cancelledButPaid?: any[];
    unexpectedPaid?: any[];
    pendingSubCounts?: Record<number, number>;
  } = {}) {
    const groupFindMany = jest.fn(async (args: any): Promise<any[]> => {
      const status = args?.where?.status;
      if (status === 1) return opts.pendingButLeft ?? [];
      if (status === 10) return opts.cancelledButPaid ?? [];
      if (status === 2) return opts.paidGroups ?? [];
      return [];
    });
    const orderFindMany = jest.fn(async (args: any): Promise<any[]> => {
      // 异常到账扫描：status=10 且已真实收款；其余（料账漂移等）本组用例统一返回空
      if (args?.where?.status === 10) return opts.unexpectedPaid ?? [];
      return [];
    });
    const orderUpdateMany = jest.fn(async (): Promise<any> => ({ count: 0 }));
    const groupUpdateMany = jest.fn(async (): Promise<any> => ({ count: 0 }));
    const prisma: any = {
      user: { findFirst: jest.fn(async (): Promise<any> => ({ id: 1 })) },
      order: {
        findMany: orderFindMany,
        count: jest.fn(async (args: any): Promise<number> => opts.pendingSubCounts?.[args.where.groupId] ?? 0),
        updateMany: orderUpdateMany,
      },
      orderGroup: { findMany: groupFindMany, updateMany: groupUpdateMany },
      paymentTransaction: { findUnique: jest.fn(async (): Promise<any> => ({ id: 1 })) },
      notification: { create: jest.fn(async (): Promise<any> => ({})) },
    };
    const svc = new JobService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { retryPendingGroupSubs: jest.fn(), reconcilePendingRecharges: jest.fn() } as any,
    );
    return { svc, prisma, groupFindMany, orderFindMany, orderUpdateMany, groupUpdateMany };
  }

  const grp = (id: number) => ({ id, groupNo: `G${id}` });

  it('待付款组(status1)却已有子单 2/8/10 → 告警 group-source-drift，只报不改', async () => {
    const { svc, prisma, orderUpdateMany, groupUpdateMany } = makeReconcileService({
      pendingButLeft: [grp(41)],
    });

    const res = await svc.reconcileDaily();

    expect(res.alerts).toEqual([
      {
        kind: 'group-source-drift',
        refId: 41,
        detail: '待付款组 G41 但子单已离开待付款（status 2/8/10），需人工核对',
      },
    ]);
    // 查询交给数据库筛（orders.some），且只取 id/groupNo，不把子单全拉进内存
    const call = prisma.orderGroup.findMany.mock.calls.find((c: any) => c[0]?.where?.status === 1);
    expect(call?.[0]).toEqual({
      where: { status: 1, orders: { some: { status: { in: [2, 8, 10] }, deletedAt: null } } },
      select: { id: true, groupNo: true },
    });
    expect(orderUpdateMany).not.toHaveBeenCalled();
    expect(groupUpdateMany).not.toHaveBeenCalled();
    expect(prisma.notification.create).toHaveBeenCalledTimes(1);
  });

  it('已取消组(status10)却仍有子单 2/8 → 告警 group-source-drift', async () => {
    const { svc, prisma, orderUpdateMany, groupUpdateMany } = makeReconcileService({
      cancelledButPaid: [grp(42)],
    });

    const res = await svc.reconcileDaily();

    expect(res.alerts).toEqual([
      {
        kind: 'group-source-drift',
        refId: 42,
        detail: '已取消组 G42 仍有已付款/已完成子单（status 2/8），需人工核对',
      },
    ]);
    const call = prisma.orderGroup.findMany.mock.calls.find((c: any) => c[0]?.where?.status === 10);
    expect(call?.[0]).toEqual({
      where: { status: 10, orders: { some: { status: { in: [2, 8] }, deletedAt: null } } },
      select: { id: true, groupNo: true },
    });
    expect(orderUpdateMany).not.toHaveBeenCalled();
    expect(groupUpdateMany).not.toHaveBeenCalled();
  });

  it('取消后仍真实到账 → 告警 unexpected-payment（只报不改、不做退款）', async () => {
    const { svc, prisma, orderUpdateMany, groupUpdateMany } = makeReconcileService({
      unexpectedPaid: [{ id: 51, orderNo: 'O51', payTradeNo: 'T51', paidAmount: 3000 }],
    });

    const res = await svc.reconcileDaily();

    expect(res.alerts).toEqual([
      {
        kind: 'unexpected-payment',
        refId: 51,
        detail: '订单 O51 已取消但仍收到付款 30.00 元（tradeNo=T51），异常到账，需人工核对',
      },
    ]);
    // 查询条件：已取消 + 有微信单号 + 到账时间在最近 7 天内（缺一不算异常到账）。
    // 时间窗是必须的：status=10 + payTradeNo 是永久集合，写成 payTime:{ not: null } 会让同一批
    // 历史老单每天 04:00 被再报一次，永不收敛，最终把新漂移挤出 500 字通知。
    const call = orderFindManyCall(prisma);
    expect(call?.[0].where.status).toBe(10);
    expect(call?.[0].where.payTradeNo).toEqual({ not: null });
    expect(call?.[0].where.deletedAt).toBe(null);
    const gte: Date = call?.[0].where.payTime?.gte;
    expect(gte).toBeInstanceOf(Date);
    const windowDays = (Date.now() - gte.getTime()) / 86400000;
    expect(windowDays).toBeGreaterThan(6.9);
    expect(windowDays).toBeLessThan(7.1);
    expect(call?.[0].select).toEqual({ id: true, orderNo: true, payTradeNo: true, paidAmount: true });
    // 只读：不翻状态、不写任何台账
    expect(orderUpdateMany).not.toHaveBeenCalled();
    expect(groupUpdateMany).not.toHaveBeenCalled();
    expect(prisma.notification.create).toHaveBeenCalledTimes(1);
  });

  it('保留既有 group-drift：已付款组仍有待付子单时照常告警', async () => {
    const { svc } = makeReconcileService({
      paidGroups: [grp(43)],
      pendingSubCounts: { 43: 2 },
    });

    const res = await svc.reconcileDaily();

    expect(res.alerts).toEqual([
      {
        kind: 'group-drift',
        refId: 43,
        detail: '支付组 G43 已付款但仍有 2 张子单待付款（激活不完整），需人工核对',
      },
    ]);
  });

  it('无漂移时不发通知', async () => {
    const { svc, prisma } = makeReconcileService({});

    const res = await svc.reconcileDaily();

    expect(res.alerts).toEqual([]);
    expect(prisma.notification.create).not.toHaveBeenCalled();
  });
});

function orderFindManyCall(prisma: any) {
  return prisma.order.findMany.mock.calls.find((c: any) => c[0]?.where?.status === 10);
}

describe('JobService.reconcileBalances', () => {
  it('余额与流水累计不一致 → 告警；一致 → 不打扰', async () => {
    const prisma: any = {
      $queryRaw: jest.fn(async () => [{ id: 7, balance: 10000, logSum: 8000 }]),
      user: { findFirst: jest.fn(async () => ({ id: 1 })) },
      notification: { create: jest.fn(async () => ({})) },
    };
    const svc = new JobService(prisma, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    const res = await svc.reconcileBalances();
    expect(res.alerts).toEqual([
      {
        kind: 'balance-drift', refId: 7,
        detail: '会员 #7 余额 100.00 元，与余额流水累计 80.00 元不一致，需人工核对',
      },
    ]);
    expect(prisma.notification.create).toHaveBeenCalledTimes(1);

    prisma.$queryRaw.mockResolvedValue([]);
    const clean = await svc.reconcileBalances();
    expect(clean.alerts).toEqual([]);
    expect(prisma.notification.create).toHaveBeenCalledTimes(1);
  });
});
