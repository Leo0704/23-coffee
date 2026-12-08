/**
 * 统计口径单测（假 prisma，不开真库）：
 *  - 营收含 status=10 的晚到款（payTime 在窗口内，payMethod 仍排除免单/余额）
 *  - 净收入 = 订单外部收款 + 充值到账（小店不做退款，不再扣减任何退款）
 *  - 到账流水只含「收款 + 充值」两类，没有退款行/退款合计
 */
import { AdminStatsService } from './admin-stats.service';

function makeSvc(prisma: any) {
  return new AdminStatsService(prisma, {} as any) as any;
}

describe('AdminStatsService.statsOverview', () => {
  function overviewSvc(opts: { orderAmount?: number; recharge?: number } = {}) {
    const prisma: any = {
      order: {
        aggregate: jest.fn(async () => ({ _sum: { paidAmount: opts.orderAmount ?? 3000 }, _count: 1 })),
      },
      balanceLog: {
        aggregate: jest.fn(async () => ({ _sum: { amount: opts.recharge ?? 0 }, _count: opts.recharge ? 1 : 0 })),
      },
      user: { count: jest.fn(async () => 5) },
    };
    return { svc: makeSvc(prisma), prisma };
  }

  it('订单收入查询包含 status=10（晚到款），并保留 payTime 窗口与 payMethod 过滤', async () => {
    const { svc, prisma } = overviewSvc();
    await svc.statsOverview();

    const where = prisma.order.aggregate.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: [2, 8, 10] });
    expect(where.payMethod).toEqual({ notIn: [0, 2] });
    expect(where.payTime.gte).toBeInstanceOf(Date);
  });

  it('净收入 = 订单外部收款 + 充值到账，不再扣减退款', async () => {
    const { svc } = overviewSvc({ orderAmount: 3000, recharge: 500 });

    const res = await svc.statsOverview();

    expect(res.dailyRevenue).toBe(3500);
    expect(res.monthlyRevenue).toBe(3500);
    expect(res.dailyOrders).toBe(2); // 1 笔外部收款 + 1 笔充值
    expect(res).not.toHaveProperty('dailyRefund');
    expect(res).not.toHaveProperty('monthlyRefund');
  });
});

describe('AdminStatsService.ledger', () => {
  it('只列收款 + 充值，没有退款行/退款合计', async () => {
    const prisma: any = {
      order: {
        findMany: jest.fn(async () => [
          {
            id: 1, orderNo: 'O1', paidAmount: 3000, payMethod: 1,
            payTime: new Date('2025-06-02T01:00:00Z'), status: 2, user: null as any,
          },
        ]),
      },
      balanceLog: {
        findMany: jest.fn(async () => [
          { id: 2, amount: 500, remark: '在线充值 5 元', createdAt: new Date('2025-06-02T00:00:00Z'), user: null as any },
        ]),
      },
    };

    const res = await makeSvc(prisma).ledger('month');

    expect(res.entries.map((e: any) => e.kind).sort()).toEqual(['order', 'recharge']);
    expect(res.entries.some((e: any) => e.kind === 'refund')).toBe(false);
    expect(res.totals).toEqual({ income: 3500, recharge: 500, net: 3500 });
  });
});
