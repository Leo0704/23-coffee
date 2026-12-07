/**
 * 冰热扣耗材（纯逻辑单测，不需要数据库）。
 *
 * 验收口径：
 *  1. 配方「基础量(temp=0) + 仅冰增量(temp=2)」叠加：冰款扣 0.25、热款扣 0.20
 *  2. 同一单里热/冰混着点，按各自温度分别算，不能合并成一个价格
 *  3. 历史订单 temp=0（迁移默认值）只命中基础量 —— 与上线前逐笔一致，不能变
 *  4. 场景维度不被温度维度破坏：仅外带的包装，堂食单仍然不扣
 *  5. 退款回补量与扣款量逐笔相等，且重复调用只生效一次
 */
import { MaterialService } from './material.service';

const MILK = 10;
const CUP = 11;

type Row = { id: number; name: string; unit: string; stock: number; alertThreshold: number; alerted: number; deletedAt: null };

function recipe(o: { materialId: number; qtyPerUnit: string; scene?: number; temp?: number }) {
  return { productId: 1, scene: 0, temp: 0, ...o };
}

/** 假 Prisma：只实现 deductForOrder / restoreForOrder 真正用到的那几个方法 */
function buildPrisma(opts: { order: any; recipes: any[]; stock?: Record<number, number> }) {
  const mats: Row[] = [
    { id: MILK, name: '牛奶', unit: 'L', stock: opts.stock?.[MILK] ?? 10, alertThreshold: 0, alerted: 0, deletedAt: null },
    { id: CUP, name: '纸杯', unit: '个', stock: opts.stock?.[CUP] ?? 100, alertThreshold: 0, alerted: 0, deletedAt: null },
  ];
  const logs: any[] = [];
  const order = { ...opts.order };

  const tx = {
    order: {
      updateMany: async ({ where, data }: any) => {
        if (where.materialSettled === 0 && data.materialSettled === 1) {
          if (order.materialSettled !== 0) return { count: 0 };
          order.materialSettled = 1;
          return { count: 1 };
        }
        if (where.materialRefunded === 0 && data.materialRefunded === 1) {
          if (order.materialRefunded !== 0) return { count: 0 };
          order.materialRefunded = 1;
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    material: {
      findUnique: async ({ where }: any) => mats.find((m) => m.id === where.id) ?? null,
      updateMany: async ({ where, data }: any) => {
        const m = mats.find((x) => x.id === where.id);
        if (!m) return { count: 0 };
        if (where.alerted === 0 && data.alerted === 1) {
          if (m.alerted === 0) { m.alerted = 1; return { count: 1 }; }
          return { count: 0 };
        }
        if (data.stock && typeof data.stock === 'object') {
          if ('decrement' in data.stock) m.stock = Number((m.stock - Number(data.stock.decrement)).toFixed(2));
          if ('increment' in data.stock) m.stock = Number((m.stock + Number(data.stock.increment)).toFixed(2));
        }
        return { count: 1 };
      },
    },
    materialLog: {
      create: async ({ data }: any) => { logs.push(data); return data; },
    },
  };

  const prisma: any = {
    order: { findUnique: async () => ({ ...order, items: opts.order.items }) },
    productMaterial: { findMany: async () => opts.recipes },
    $transaction: async (fn: any) => fn(tx),
    // 告急通知与店主查询：测试里不关心，返回空即可
    user: { findFirst: async (): Promise<null> => null },
    notification: { create: async (): Promise<Record<string, never>> => ({}) },
  };
  return { prisma, mats, logs };
}

async function deduct(order: any, recipes: any[], stock?: Record<number, number>) {
  const { prisma, mats, logs } = buildPrisma({ order, recipes, stock });
  const svc = new MaterialService(prisma);
  const r = await svc.deductForOrder(1);
  return { r, mats, logs };
}

const baseOrder = (items: any[], serveType = 2) => ({
  id: 1,
  serveType,
  materialSettled: 0,
  materialRefunded: 0,
  items,
});

describe('冰热扣耗材', () => {
  // 拿铁：牛奶基础 0.20 + 冰额外 0.05；纸杯仅外带 0.01
  const RECIPES = [
    recipe({ materialId: MILK, qtyPerUnit: '0.20' }),
    recipe({ materialId: MILK, qtyPerUnit: '0.05', temp: 2 }),
    recipe({ materialId: CUP, qtyPerUnit: '0.01', scene: 1 }),
  ];

  it('冰款 = 基础量 + 仅冰增量（0.20 + 0.05 = 0.25）', async () => {
    const { mats, logs } = await deduct(baseOrder([{ productId: 1, qty: 1, temp: 2 }]), RECIPES);
    expect(logs.map((l) => [l.materialId, l.changeAmount])).toEqual(
      expect.arrayContaining([[MILK, '-0.25'], [CUP, '-0.01']]),
    );
    expect(mats.find((m) => m.id === MILK)!.stock).toBe(9.75);
  });

  it('热款只扣基础量（不命中“仅冰”行）', async () => {
    const { mats, logs } = await deduct(baseOrder([{ productId: 1, qty: 1, temp: 1 }]), RECIPES);
    expect(logs.find((l) => l.materialId === MILK)!.changeAmount).toBe('-0.20');
    expect(mats.find((m) => m.id === MILK)!.stock).toBe(9.8);
  });

  it('同一单热冰混点：分别按各自温度累加，不并成一行', async () => {
    const { logs } = await deduct(
      baseOrder([{ productId: 1, qty: 1, temp: 1 }, { productId: 1, qty: 1, temp: 2 }]),
      RECIPES,
    );
    expect(logs.find((l) => l.materialId === MILK)!.changeAmount).toBe('-0.45'); // 0.20 + 0.25
  });

  it('历史订单 temp=0：只命中基础量，与迁移前口径一致', async () => {
    const { logs } = await deduct(baseOrder([{ productId: 1, qty: 2, temp: 0 }]), RECIPES);
    expect(logs.find((l) => l.materialId === MILK)!.changeAmount).toBe('-0.40'); // 0.20 × 2
    expect(logs.find((l) => l.materialId === CUP)).toBeTruthy(); // 打包单照扣包装
  });

  it('场景维度不被温度维度破坏：堂食单仍不扣「仅外带」包装', async () => {
    const { logs } = await deduct(baseOrder([{ productId: 1, qty: 1, temp: 2 }], 1), RECIPES);
    expect(logs.find((l) => l.materialId === CUP)).toBeFalsy();
    expect(logs.find((l) => l.materialId === MILK)!.changeAmount).toBe('-0.25');
  });

  it('幂等：同一单重复扣料只扣一次', async () => {
    const { prisma, mats } = buildPrisma({ order: baseOrder([{ productId: 1, qty: 1, temp: 2 }]), recipes: RECIPES });
    const svc = new MaterialService(prisma);
    await svc.deductForOrder(1);
    await svc.deductForOrder(1);
    expect(mats.find((m) => m.id === MILK)!.stock).toBe(9.75); // 不是 9.5
  });

  it('回补与扣除逐笔相等（同样按温度分组）', async () => {
    // 先扣：冰 1 + 热 1 → 牛奶 0.45
    const { prisma, mats, logs } = buildPrisma({
      order: baseOrder([{ productId: 1, qty: 1, temp: 1 }, { productId: 1, qty: 1, temp: 2 }]),
      recipes: RECIPES,
    });
    const svc = new MaterialService(prisma);
    await svc.deductForOrder(1);
    const afterDeduct = mats.find((m) => m.id === MILK)!.stock;
    await svc.restoreForOrder(1);
    const afterRestore = mats.find((m) => m.id === MILK)!.stock;

    const deductSum = Number(logs.filter((l) => l.materialId === MILK && l.reason === 'order-deduct').reduce((s, l) => s + Number(l.changeAmount), 0).toFixed(2));
    const restoreSum = Number(logs.filter((l) => l.materialId === MILK && l.reason === 'refund-restore').reduce((s, l) => s + Number(l.changeAmount), 0).toFixed(2));
    expect(restoreSum).toBe(-deductSum); // +0.45 vs -0.45
    expect(afterRestore).toBe(10); // 回到初始
    expect(afterDeduct).toBe(9.55);
  });

  it('重复回补只生效一次', async () => {
    const { prisma, mats } = buildPrisma({ order: baseOrder([{ productId: 1, qty: 1, temp: 2 }]), recipes: RECIPES });
    const svc = new MaterialService(prisma);
    await svc.deductForOrder(1);
    await svc.restoreForOrder(1);
    await svc.restoreForOrder(1);
    expect(mats.find((m) => m.id === MILK)!.stock).toBe(10);
  });
});
