/**
 * 咖啡豆不进耗材管理（纯逻辑单测，不需要数据库）。
 *
 * 口径：咖啡豆不建耗材档案、不进商品配方、不扣料、不告急；列表/配方回显直接滤掉存量豆耗材。
 * 豆子品种选择（bean1/bean2 名字+加价、商品 beanOption）是顾客选项，不受此限（不在本模块）。
 * 只拦明确指向咖啡豆的名字，不误伤豆奶/红豆等真耗材。
 */
import { MaterialService, isCoffeeBeanMaterialName } from './material.service';

const MILK = 10;
const BEAN = 12;

describe('isCoffeeBeanMaterialName', () => {
  it('咖啡豆相关名字一律拦', () => {
    for (const n of ['咖啡豆', '咖啡豆A', '拼配咖啡豆 1kg', 'Coffee Bean', 'coffee beans']) {
      expect(isCoffeeBeanMaterialName(n)).toBe(true);
    }
  });

  it('豆奶/豆浆/红豆等不误伤', () => {
    for (const n of ['牛奶', '豆奶', '豆浆', '红豆', '纸杯', '', null, undefined]) {
      expect(isCoffeeBeanMaterialName(n)).toBe(false);
    }
  });
});

describe('咖啡豆不进耗材：建档与改名拦截', () => {
  it('create 咖啡豆直接拒', async () => {
    const prisma: any = { material: { findFirst: jest.fn(async (): Promise<null> => null) } };
    const svc = new MaterialService(prisma);
    await expect(svc.create(1, { name: '咖啡豆A', unit: 'g', stock: 1000 })).rejects.toThrow('咖啡豆不进耗材管理');
    expect(prisma.material.findFirst).not.toHaveBeenCalled();
  });

  it('update 改名成咖啡豆直接拒', async () => {
    const prisma: any = {
      material: {
        findUnique: jest.fn(async () => ({ id: MILK, name: '牛奶', deletedAt: null as null })),
        update: jest.fn(async () => ({})),
      },
    };
    const svc = new MaterialService(prisma);
    await expect(svc.update(MILK, { name: '咖啡豆' })).rejects.toThrow('咖啡豆不进耗材管理');
    expect(prisma.material.update).not.toHaveBeenCalled();
  });

  it('list 不展示存量咖啡豆耗材', async () => {
    const prisma: any = {
      material: {
        findMany: jest.fn(async () => [
          { id: MILK, name: '牛奶', unit: 'L', stock: 10, alertThreshold: 0, alerted: 0, isActive: 1 },
          { id: BEAN, name: '咖啡豆A', unit: 'g', stock: 1000, alertThreshold: 0, alerted: 0, isActive: 1 },
        ]),
      },
    };
    const svc = new MaterialService(prisma);
    const list = await svc.list();
    expect(list.map((m: any) => m.name)).toEqual(['牛奶']);
  });
});

describe('咖啡豆不进耗材：配方拦截', () => {
  it('saveProductRecipe 含咖啡豆耗材直接拒', async () => {
    const prisma: any = {
      product: { findUnique: jest.fn(async () => ({ id: 1, tempOption: 0 })) },
      material: { findMany: jest.fn(async () => [{ id: BEAN, name: '咖啡豆A' }]) },
    };
    const svc = new MaterialService(prisma);
    await expect(svc.saveProductRecipe(1, [{ materialId: BEAN, qtyPerUnit: 18 }])).rejects.toThrow('咖啡豆不进耗材管理');
  });

  it('getProductRecipe 滤掉存量咖啡豆行', async () => {
    const prisma: any = {
      productMaterial: {
        findMany: jest.fn(async () => [
          { productId: 1, materialId: MILK, qtyPerUnit: '0.20', scene: 0, temp: 0 },
          { productId: 1, materialId: BEAN, qtyPerUnit: '18', scene: 0, temp: 0 },
        ]),
      },
      material: {
        findMany: jest.fn(async () => [
          { id: MILK, name: '牛奶', unit: 'L' },
          { id: BEAN, name: '咖啡豆A', unit: 'g' },
        ]),
      },
    };
    const svc = new MaterialService(prisma);
    const rows = await svc.getProductRecipe(1);
    expect(rows.map((r: any) => r.materialId)).toEqual([MILK]);
  });
});

describe('咖啡豆不进耗材：存量配方扣料兜底', () => {
  it('订单扣料跳过咖啡豆耗材（不扣、不记流水），牛奶照扣', async () => {
    type Row = { id: number; name: string; unit: string; stock: number; alertThreshold: number; alerted: number; deletedAt: null };
    const mats: Row[] = [
      { id: MILK, name: '牛奶', unit: 'L', stock: 10, alertThreshold: 0, alerted: 0, deletedAt: null },
      { id: BEAN, name: '咖啡豆A', unit: 'g', stock: 1000, alertThreshold: 0, alerted: 0, deletedAt: null },
    ];
    const logs: any[] = [];
    const order: any = { id: 1, serveType: 2, materialSettled: 0, items: [{ productId: 1, qty: 2, temp: 1 }] };
    const recipes = [
      { productId: 1, materialId: MILK, qtyPerUnit: '0.20', scene: 0, temp: 0 },
      { productId: 1, materialId: BEAN, qtyPerUnit: '18', scene: 0, temp: 0 },
    ];
    const tx = {
      order: {
        updateMany: async ({ where, data }: any) => {
          if (where.materialSettled === 0 && data.materialSettled === 1) {
            if (order.materialSettled !== 0) return { count: 0 };
            order.materialSettled = 1;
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
          if (data.stock && typeof data.stock === 'object' && 'decrement' in data.stock) {
            m.stock = Number((m.stock - Number(data.stock.decrement)).toFixed(2));
          }
          return { count: 1 };
        },
      },
      materialLog: { create: async ({ data }: any) => { logs.push(data); return data; } },
    };
    const prisma: any = {
      order: { findUnique: async () => ({ ...order, items: order.items }) },
      productMaterial: { findMany: async () => recipes },
      $transaction: async (fn: any) => fn(tx),
      user: { findFirst: async (): Promise<null> => null },
      notification: { create: async () => ({}) },
    };
    const svc = new MaterialService(prisma);
    await svc.deductForOrder(1);
    expect(mats.find((m) => m.id === MILK)!.stock).toBe(9.6); // 0.20 × 2
    expect(mats.find((m) => m.id === BEAN)!.stock).toBe(1000); // 一克不动
    expect(logs.map((l) => l.materialId)).toEqual([MILK]);
  });
});
