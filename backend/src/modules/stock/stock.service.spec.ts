/**
 * stock 模块单测（综合评估报告阶段二-11：后台直改库存旁路此前 0 测试）。
 * 核心是 applyOn 的账本不变量：条件扣减防超扣、每笔变动必有流水、现做跳过、null 库存只放回补。
 * PrismaService 用内存假库（product/stockLog 两张表 + updateMany 语义照抄），不开真库。
 */
import { StockService, openMinuteOfPickupStart } from './stock.service';

/** 极简假 prisma：只实现 stock.service 用到的面。updateMany 带 where.stock.gte 条件（照抄条件扣减语义） */
function makeFakePrisma(products: Map<number, any>, logs: any[]) {
  const txLike: any = {
    product: {
      findUnique: jest.fn(async ({ where: { id } }: any) => products.get(id) ?? null),
      update: jest.fn(async ({ where: { id }, data }: any) => {
        const p = products.get(id);
        Object.assign(p, data);
        return p;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const p = products.get(where.id);
        if (!p) return { count: 0 };
        if (where.stock?.gte != null && p.stock < where.stock.gte) return { count: 0 }; // 条件扣减失败
        Object.assign(p, data.stock?.increment != null ? { stock: p.stock + data.stock.increment } : data);
        return { count: 1 };
      }),
    },
    stockLog: { create: jest.fn(async ({ data }: any) => (logs.push(data), data)) },
  };
  const prisma: any = {
    ...txLike,
    $transaction: jest.fn(async (fn: any) => (typeof fn === 'function' ? fn(txLike) : Promise.all(fn))),
    shop: { findMany: jest.fn(async (): Promise<any[]> => []) },
  };
  return prisma;
}

function svcOver(products: any[]) {
  const map = new Map(products.map((p) => [p.id, { stock: 10, stockMode: 2, dailyQuota: null, salesCount: 0, isActive: 1, categoryId: 1, shopId: 1, categoryRel: { madeNow: 0, name: 'c', parentId: null }, ...p }]));
  const prisma = makeFakePrisma(map, ((svcOver as any).logs ??= []) as any[]);
  return { svc: new StockService(prisma, {} as any), prisma, map, logs: (svcOver as any).logs };
}

const op = { id: 1, role: 2 };

describe('StockService（库存账本旁路）', () => {
  beforeEach(() => { (svcOver as any).logs = []; });

  // ---------- 后台直改库存（旁路入口）----------
  it('setStock 改现做商品 → 拒绝（现做不记件数）', async () => {
    const { svc } = svcOver([{ id: 1, stock: null, stockMode: 1, categoryRel: { madeNow: 0, name: 'c' } }]);
    await expect(svc.setStock(1, 5, op.id)).rejects.toThrow(/现做/);
  });
  it('setStock 不存在的商品 → PRODUCT_NOT_FOUND', async () => {
    const { svc } = svcOver([]);
    await expect(svc.setStock(999, 5, op.id)).rejects.toThrow();
  });
  it('setStock 负数/小数 → 取整夹到 0', async () => {
    const { svc, map } = svcOver([{ id: 1 }]);
    await svc.setStock(1, -3.7, op.id);
    expect(map.get(1)!.stock).toBe(0);
  });
  it('setStock：直接设目标值，流水记差额且 after=target', async () => {
    const { svc, logs } = svcOver([{ id: 1, stock: 10 }]);
    await svc.setStock(1, 4, op.id, '盘点');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ productId: 1, changeAmount: -6, afterAmount: 4, reason: 'manual', operatorId: op.id });
  });
  it('setStock 0=售罄 / 从 0 补货=restock（流水 reason 语义）', async () => {
    const { svc, logs, map } = svcOver([{ id: 1, stock: 5 }]);
    await svc.setStock(1, 0, op.id);
    expect(logs[0].reason).toBe('sold-out');
    await svc.setStock(1, 8, op.id);
    expect(logs[1].reason).toBe('restock');
    expect(map.get(1)!.stock).toBe(8);
  });

  // ---------- deduct / restore 账本不变量 ----------
  it('deduct 库存不足 → false（不抛错、不写流水）', async () => {
    const { svc, logs } = svcOver([{ id: 1, stock: 2 }]);
    await expect(svc.deduct(1, 5, 'order-deduct')).resolves.toBe(false);
    expect(logs).toHaveLength(0);
  });
  it('deduct 成功：扣减 + 流水 after 为扣后真实值', async () => {
    const { svc, logs } = svcOver([{ id: 1, stock: 10 }]);
    await expect(svc.deduct(1, 4, 'order-deduct', 88)).resolves.toBe(true);
    expect(logs[0]).toMatchObject({ changeAmount: -4, afterAmount: 6, reason: 'order-deduct', orderId: 88 });
  });
  it('stock=null（不记件数商品）→ 扣减拒绝、回补放行且不写流水', async () => {
    const { svc, logs, prisma } = svcOver([{ id: 1, stock: null }]);
    await expect(svc.deduct(1, 1, 'order-deduct')).resolves.toBe(false);
    await expect(svc.restoreInTx(prisma, 1, 1, 'cancel-restore')).resolves.toBe(true);
    expect(logs).toHaveLength(0);
  });
  it('stockMode=1（商品级现做）→ 扣/补都直接放行（产能不受件数约束的设计约定）', async () => {
    const { svc, logs } = svcOver([{ id: 1, stock: null, stockMode: 1, categoryRel: { madeNow: 0, name: 'c' } }]);
    await expect(svc.deduct(1, 100, 'order-deduct')).resolves.toBe(true);
    expect(logs).toHaveLength(0);
  });
  it('restoreInTx 在调用方事务连接上执行（P0-3 对称面），且流水 after 为回补后值', async () => {
    const { svc, prisma, logs } = svcOver([{ id: 1, stock: 3 }]);
    const called: string[] = [];
    const tx = new Proxy(prisma, { get(t: any, k: string) { called.push(k); return t[k]; } });
    await svc.restoreInTx(tx, 1, 2, 'cancel-restore', 55);
    expect(called).toContain('stockLog'); // 流水写在同一连接上 = 与订单状态翻转同生共死
    expect(logs[0]).toMatchObject({ changeAmount: 2, afterAmount: 5, reason: 'cancel-restore', orderId: 55 });
  });

  // ---------- 纯函数 ----------
  it('openMinuteOfPickupStart：TIME 列 UTC 伪影直接取 HH:mm + 默认 10:00', () => {
    // TIME 列经 mysql 驱动读回是 1970 基准 UTC Date，hhmmOfUtcTime 取的是存进去时的原样 HH:mm
    expect(openMinuteOfPickupStart('1970-01-01T08:30:00.000Z', new Date())).toBe(8 * 60 + 30);
    expect(openMinuteOfPickupStart('', new Date())).toBe(10 * 60);
  });
});

describe('StockService.resetShop（开门补库存不覆盖开门前的扣减）', () => {
  function makeResetSvc(opts: { stock: number; quota: number; used: number; items?: any[] }) {
    const products = new Map<number, any>([
      [1, { id: 1, stock: opts.stock, stockMode: 2, dailyQuota: opts.quota, isActive: 1, categoryRel: { madeNow: 1 } }],
    ]);
    const logs: any[] = [];
    const prisma: any = {
      product: {
        findMany: jest.fn(async () => [...products.values()]),
        update: jest.fn(async ({ where, data }: any) => {
          Object.assign(products.get(where.id), data);
          return products.get(where.id);
        }),
      },
      order: { findMany: jest.fn(async () => [{ items: opts.items ?? [{ productId: 1, qty: opts.used, stockDeducted: 1 }] }]) },
      // 重置在事务内先 SELECT ... FOR UPDATE 锁行读现值：mock 按当前 map 库存返回
      $queryRaw: jest.fn(async () => [{ stock: products.get(1).stock }]),
      stockLog: { create: jest.fn(async ({ data }: any) => (logs.push(data), data)) },
      $transaction: jest.fn(async (fn: any) => (typeof fn === 'function' ? fn(prisma) : Promise.all(fn))),
    };
    const svc = new StockService(prisma, {} as any);
    return { svc, prisma, products, logs };
  }

  it('今日已下单 3 件、库存已被扣到 7：补库存后仍是 7（旧实现会设回 10）', async () => {
    const { svc, products } = makeResetSvc({ stock: 7, quota: 10, used: 3 });
    const n = await (svc as any).resetShop(1, new Date());
    expect(n).toBe(0); // target=10-3=7，与当前一致
    expect(products.get(1).stock).toBe(7);
  });

  it('库存还没扣（10）、今日已下单 3 件：补到 7，流水记 -3', async () => {
    const { svc, products, logs } = makeResetSvc({ stock: 10, quota: 10, used: 3 });
    const n = await (svc as any).resetShop(1, new Date());
    expect(n).toBe(1);
    expect(products.get(1).stock).toBe(7);
    expect(logs[0]).toMatchObject({ changeAmount: -3, afterAmount: 7, reason: 'daily-reset' });
    expect(String(logs[0].note)).toContain('已下单 3 件');
  });

  it('预约明细（stockDeducted=0）不占到店现货：只扣到店那 2 件', async () => {
    const { svc, products, logs } = makeResetSvc({
      stock: 10, quota: 10, used: 0,
      items: [
        { productId: 1, qty: 3, stockDeducted: 0 }, // 预约，不占现货
        { productId: 1, qty: 2, stockDeducted: 1 }, // 到店，占现货
      ],
    });
    const n = await (svc as any).resetShop(1, new Date());
    expect(n).toBe(1);
    expect(products.get(1).stock).toBe(8);
    expect(logs[0]).toMatchObject({ changeAmount: -2, afterAmount: 8 });
    expect(String(logs[0].note)).toContain('已下单 2 件');
  });
});
