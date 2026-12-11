/**
 * 统计口径单测（假 prisma，不开真库）：
 *  - 营收含 status=10 的晚到款（payTime 在窗口内，payMethod 仍排除免单/余额）
 *  - 净收入 = 订单外部收款 + 充值到账（小店不做退款，不再扣减任何退款）
 *  - 到账流水只含「收款 + 充值」两类，没有退款行/退款合计
 */
import * as crypto from 'crypto';
import { AdminStatsService, formatOrderItemLabel } from './admin-stats.service';
import { ErrorCode } from '../../common/enums/error-code.enum';

function makeSvc(prisma: any) {
  return new AdminStatsService(prisma, {} as any) as any;
}

describe('AdminStatsService.statsOverview', () => {
  function overviewSvc(opts: { orderAmount?: number; recharge?: number } = {}) {
    const prisma: any = {
      order: {
        aggregate: jest.fn(async () => ({ _sum: { paidAmount: opts.orderAmount ?? 3000 }, _count: 1 })),
        findMany: jest.fn(async (): Promise<any[]> => []),
      },
      balanceLog: {
        aggregate: jest.fn(async () => ({ _sum: { amount: opts.recharge ?? 0 }, _count: opts.recharge ? 1 : 0 })),
      },
      orderGroup: { findMany: jest.fn(async (): Promise<any[]> => []) },
      paymentTransaction: { findMany: jest.fn(async (): Promise<any[]> => []) },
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

  it('重复/异常到账：payment_transactions 里没有被订单/组认领的微信单也要计入营收与笔数', async () => {
    const { svc, prisma } = overviewSvc({ orderAmount: 3000, recharge: 0 });
    prisma.paymentTransaction.findMany.mockResolvedValue([
      { id: 9, orderId: 1, amount: 1000, tradeNo: 'T2', finishedAt: new Date() },
    ]);

    const res = await svc.statsOverview();

    expect(res.dailyRevenue).toBe(4000);
    expect(res.dailyOrders).toBe(2); // 1 笔订单 + 1 笔异常到账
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
      orderGroup: { findMany: jest.fn(async (): Promise<any[]> => []) },
      paymentTransaction: { findMany: jest.fn(async (): Promise<any[]> => []) },
    };

    const res = await makeSvc(prisma).ledger('month');

    expect(res.entries.map((e: any) => e.kind).sort()).toEqual(['order', 'recharge']);
    expect(res.entries.some((e: any) => e.kind === 'refund')).toBe(false);
    expect(res.totals).toEqual({ income: 3500, recharge: 500, net: 3500 });
  });

  it('重复付款：流水里没有对应订单/组 payTradeNo 的微信单单独列 exception，并计入收入', async () => {
    const prisma: any = {
      order: {
        findMany: jest.fn(async () => [
          {
            id: 1, orderNo: 'O1', paidAmount: 3000, payMethod: 1, payTradeNo: 'T1',
            payTime: new Date('2025-06-02T01:00:00Z'), status: 2, user: null as any,
          },
        ]),
      },
      balanceLog: { findMany: jest.fn(async (): Promise<any[]> => []) },
      orderGroup: { findMany: jest.fn(async (): Promise<any[]> => []) },
      paymentTransaction: {
        findMany: jest.fn(async () => [
          { id: 9, orderId: 1, amount: 1000, tradeNo: 'T2', finishedAt: new Date('2025-06-02T02:00:00Z') },
        ]),
      },
    };

    const res = await makeSvc(prisma).ledger('month');

    expect(res.entries.map((e: any) => e.kind).sort()).toEqual(['exception', 'order']);
    expect(res.entries.find((e: any) => e.kind === 'exception')).toMatchObject({
      orderId: 1, refNo: 'T2', amount: 1000, payText: '重复/异常到账',
    });
    expect(res.totals.income).toBe(4000);
  });
});


describe('formatOrderItemLabel（工作台待办展示冰热/豆子）', () => {
  it('备注里已有的冰/豆不重复，规格和糖度都保留', () => {
    expect(formatOrderItemLabel({
      productSnapshot: { name: '美式' },
      specName: '大杯',
      temp: 2,
      beanName: '耶加雪菲',
      customOptions: { message: '少糖 / 冰 / 耶加雪菲' },
    })).toBe('美式（大杯） 少糖 / 冰 / 耶加雪菲');
  });

  it('没有备注时用结构化字段兜底', () => {
    expect(formatOrderItemLabel({
      productSnapshot: { name: '拿铁' },
      temp: 1,
      beanName: '拼配',
    })).toBe('拿铁（热 / 拼配）');
  });
});

/**
 * 登录限流（IP + 账号双维度）：
 *  - 未锁错密：双键各 incr 一次并刷 TTL，抛 JWT_INVALID
 *  - incr 返回值达阈值：直接抛「尝试过多」（以原子返回值为准，不用读快照）
 *  - 已锁 + 错密：不再累计，直接拒绝
 *  - 已锁 + 对密：放行并清双键（店主不被锁死）
 */
describe('AdminStatsService.login 限流', () => {
  const GOOD_PASS = 'correct-horse-battery-staple';
  let savedHash: string | undefined;
  let savedUser: string | undefined;

  function scryptHash(pass: string) {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(pass, salt, 64);
    return `scrypt:${salt.toString('base64')}:${hash.toString('base64')}`;
  }

  function loginSvc(opts: { ipCount?: string | null; acctCount?: string | null; incrResults?: number[] } = {}) {
    const redis: any = {
      get: jest.fn(async (key: string) =>
        key.includes(':account:') ? (opts.acctCount ?? null) : (opts.ipCount ?? null),
      ),
      incr: jest.fn(async () => (opts.incrResults?.length ? opts.incrResults.shift()! : 1)),
      del: jest.fn(async () => {}),
      set: jest.fn(async () => {}),
      raw: { expire: jest.fn(async () => {}) },
    };
    const prisma: any = { shop: { findFirst: jest.fn(async () => ({ bakerId: 7 })) } };
    const svc = new AdminStatsService(prisma, redis) as any;
    return { svc, redis };
  }

  beforeAll(() => {
    savedHash = process.env.ADMIN_PASS_HASH;
    savedUser = process.env.ADMIN_USER;
    process.env.ADMIN_USER = 'boss';
    process.env.ADMIN_PASS_HASH = scryptHash(GOOD_PASS);
  });

  afterAll(() => {
    if (savedHash === undefined) delete process.env.ADMIN_PASS_HASH; else process.env.ADMIN_PASS_HASH = savedHash;
    if (savedUser === undefined) delete process.env.ADMIN_USER; else process.env.ADMIN_USER = savedUser;
  });

  it('未锁时错密：IP 与账号双键各计数一次，抛 JWT_INVALID', async () => {
    const { svc, redis } = loginSvc({ incrResults: [2, 2] });
    await expect(svc.login('boss', 'wrong-password', '1.2.3.4')).rejects.toMatchObject({ code: ErrorCode.JWT_INVALID });
    expect(redis.incr).toHaveBeenCalledTimes(2);
    expect(redis.incr.mock.calls.map((c: any[]) => c[0]).sort()).toEqual([
      'admin:fail:1.2.3.4:boss',
      'admin:fail:account:boss',
    ]);
    expect(redis.raw.expire).toHaveBeenCalledTimes(2);
  });

  it('本次 incr 达到阈值（第 5 次）：直接抛尝试过多', async () => {
    const { svc } = loginSvc({ incrResults: [5, 5] });
    await expect(svc.login('boss', 'wrong-password', '1.2.3.4')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
    });
  });

  it('账号已锁时错密：不再累计计数，直接拒绝', async () => {
    const { svc, redis } = loginSvc({ acctCount: '5' });
    await expect(svc.login('boss', 'wrong-password', '9.9.9.9')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
    });
    expect(redis.incr).not.toHaveBeenCalled();
  });

  it('账号已锁时密码正确：放行并清双键（店主不被锁死）', async () => {
    const { svc, redis } = loginSvc({ acctCount: '9', ipCount: '9' });
    const res = await svc.login('boss', GOOD_PASS, '9.9.9.9');
    expect(res.token).toBeTruthy();
    expect(res.userInfo).toMatchObject({ username: 'boss', role: 2 });
    expect(redis.del).toHaveBeenCalledTimes(2);
    expect(redis.set).toHaveBeenCalledWith('session:admin:7', expect.any(String), 60 * 60 * 24 * 30);
  });

  it('用户名不对但密码对：仍拒绝（恒定验密后比对用户名）', async () => {
    const { svc, redis } = loginSvc({});
    await expect(svc.login('intruder', GOOD_PASS, '1.2.3.4')).rejects.toMatchObject({ code: ErrorCode.JWT_INVALID });
    expect(redis.incr).toHaveBeenCalledTimes(2);
  });
});

describe('AdminStatsService.unfinishedPreorders（先过滤再截断）', () => {
  it('60 笔当天单在前 + 1 笔预约单在第 61 位：预约单不被 take:50 窗口漏掉', async () => {
    const mkRow = (id: number, createdAt: string, payTime: string) => ({
      id, orderNo: `O${id}`, pickupDate: new Date(Date.UTC(2026, 11, 20)),
      createdAt: new Date(createdAt), items: [{ productId: 5 }], _payTime: payTime,
    });
    const rows = [
      ...Array.from({ length: 60 }, (_, i) => mkRow(i + 1, '2026-12-20T02:00:00Z', `2026-12-20T03:${String(i).padStart(2, '0')}:00Z`)),
      mkRow(999, '2026-12-19T02:00:00Z', '2026-12-20T04:00:00Z'), // 北京 12-19 下单订 12-20 = 预约
    ];
    const prisma: any = {
      order: {
        // 忠实模拟 Prisma 的 take：服务若再在过滤前 take:50，第 61 位的预约单会被切掉
        findMany: jest.fn(async (args: any = {}) => (args.take ? rows.slice(0, args.take) : rows)),
      },
    };
    const res = await makeSvc(prisma).unfinishedPreorders();
    expect(res.count).toBe(1);
    expect(res.list).toEqual([{ id: 999, orderNo: 'O999' }]);
  });
});

describe('AdminStatsService.preorderSummary（预约统计，只读不拦截）', () => {
  it('按取餐日 + 商品汇总；取消单不算', async () => {
    const prisma: any = {
      category: { findMany: jest.fn(async () => [{ id: 10, name: '预约甜品' }]) },
      product: {
        findMany: jest.fn(async () => [
          { id: 5, name: '芝士蛋糕', categoryId: 10, stock: 0, dailyQuota: 10, isActive: 1, categoryRel: { name: '预约甜品', parentId: null as any } },
        ]),
      },
      order: {
        findMany: jest.fn(async () => [
          { items: [{ productId: 5, qty: 2 }] },
          { items: [{ productId: 5, qty: 1 }] },
        ]),
      },
    };
    const res = await makeSvc(prisma).preorderSummary('2026-12-20');
    expect(res.date).toBe('2026-12-20');
    expect(res.products).toEqual([
      {
        id: 5, name: '芝士蛋糕', categoryName: '预约甜品', weekday: null,
        stock: 0, dailyQuota: 10, isActive: 1, preorderQty: 3,
      },
    ]);
    // 查询条件：该取餐日 + 有效状态（1/2/8），取消(10)不算
    const where = prisma.order.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: [1, 2, 8] });
  });

  it('星期甜品：提前订的算预约并计数；当天进店买的不算（不占预约口径）', async () => {
    const weekdayItem = (qty: number, createdAt: string) => ({
      createdAt: new Date(createdAt),
      items: [{
        productId: 6, qty,
        product: { preorder: 0, categoryRel: { preorder: 0, weekday: 0 } },
      }],
    });
    const prisma: any = {
      category: { findMany: jest.fn(async () => [{ id: 25, name: '周日' }]) },
      product: {
        findMany: jest.fn(async () => [
          { id: 6, name: '焦糖布丁', categoryId: 25, stock: 8, dailyQuota: 10, isActive: 1, preorder: 0, categoryRel: { name: '周日', parentId: 7, preorder: 0, weekday: 0 } },
        ]),
      },
      order: {
        findMany: jest.fn(async () => [
          weekdayItem(2, '2026-12-19T10:00:00Z'), // 北京 12-19 下单订 12-20 → 预约，计 2
          weekdayItem(3, '2026-12-20T02:00:00Z'), // 北京 12-20 当天进店 → 堂食，不计
        ]),
      },
    };
    const res = await makeSvc(prisma).preorderSummary('2026-12-20');
    expect(res.products).toHaveLength(1);
    expect(res.products[0].preorderQty).toBe(2);
    expect(res.products[0].weekday).toBe(0);
    // 只显示已产生的预约单：当天进店那单不进明细，提前订那单进明细且件数只算预约行
    expect(res.orderCount).toBe(1);
    expect(res.orders[0].items).toEqual([{ productId: 6, name: '焦糖布丁', qty: 2, specName: '' }]);
    expect(res.totalQty).toBe(2);
  });
});
