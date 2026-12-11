/**
 * 商品选项算价/归一的纯逻辑单测（不需要数据库）。
 *
 * 验收口径（钱的部分必须钉死）：
 *  1. 统一杯型：标准杯=基础价，大杯=基础价+店铺统一加价
 *  2. 豆子加价叠加在杯型之后；豆子①通常是 0 元
 *  3. 没开杯型的商品（蛋糕）仍然按自己的规格价，不受影响
 *  4. 冰热：只有冰/只有热时强制记对应温度，不信任前端
 *  5. 豆子：只有两个豆名都配了才让选；只配一个就不给选择
 */
import { OrderCreateService } from './order-create.service';

// 这些方法不碰数据库/队列，依赖直接给空对象即可
const svc: any = new OrderCreateService({} as any, {} as any, {} as any, {} as any, {} as any);

const drink: any = { basePrice: 1800, cupSize: 1, specType: 1, specConfig: null, tempOption: 2, beanOption: 1 };
const cake: any = { basePrice: 6800, cupSize: 0, specType: 2, specConfig: [{ name: '6寸', price: 6800 }, { name: '8寸', price: 9800 }], tempOption: 0, beanOption: 0 };
const shop: any = { largeCupExtra: 300, bean1Name: '拼配', bean1Extra: 0, bean2Name: '耶加雪菲', bean2Extra: 400 };

describe('商品选项：算价', () => {
  it('标准杯 = 基础价；大杯 = 基础价 + 店铺统一加价', () => {
    expect(svc.calcUnitPrice(drink, shop, { specName: '标准杯' }, 0)).toBe(1800);
    expect(svc.calcUnitPrice(drink, shop, { specName: '大杯' }, 0)).toBe(2100);
  });

  it('豆子加价叠加在杯型之后', () => {
    expect(svc.calcUnitPrice(drink, shop, { specName: '大杯' }, 400)).toBe(2500); // 1800+300+400
    expect(svc.calcUnitPrice(drink, shop, { specName: '标准杯' }, 400)).toBe(2200);
  });

  it('没开杯型的商品按自己的规格价，不受统一加价影响', () => {
    expect(svc.calcUnitPrice(cake, shop, { specName: '6寸' }, 0)).toBe(6800);
    expect(svc.calcUnitPrice(cake, shop, { specName: '8寸' }, 0)).toBe(9800);
  });

  it('不存在的规格名直接拒（不按基础价放行）', () => {
    expect(() => svc.calcUnitPrice(drink, shop, { specName: '超大杯' }, 0)).toThrow(/规格不存在/);
    expect(() => svc.calcUnitPrice(cake, shop, { specName: '10寸' }, 0)).toThrow(/规格不存在/);
    // 不传规格名仍按基础价（兼容老客户端）
    expect(svc.calcUnitPrice(cake, shop, {}, 0)).toBe(6800);
  });

  it('大杯加价没填(0)时，大杯不会偷偷加钱', () => {
    expect(svc.calcUnitPrice(drink, { ...shop, largeCupExtra: 0 }, { specName: '大杯' }, 0)).toBe(1800);
  });
});

describe('商品选项：冰热归一', () => {
  it('冰热都有：前端传什么就记什么', () => {
    expect(svc.resolveTemp({ tempOption: 2 }, 1)).toEqual({ temp: 1 });
    expect(svc.resolveTemp({ tempOption: 2 }, 2)).toEqual({ temp: 2 });
  });

  it('只有冰：传热是过期数据，直接拒', () => {
    expect(() => svc.resolveTemp({ tempOption: 1 }, 1)).toThrow();
    expect(svc.resolveTemp({ tempOption: 1 }, undefined)).toEqual({ temp: 2 });
  });

  it('只有热：不传也记热；传冰直接拒', () => {
    expect(svc.resolveTemp({ tempOption: 3 }, undefined)).toEqual({ temp: 1 });
    expect(() => svc.resolveTemp({ tempOption: 3 }, 2)).toThrow();
  });

  it('不分冰热：记 0，前端硬传温度算数据过期', () => {
    expect(svc.resolveTemp({ tempOption: 0 }, undefined)).toEqual({ temp: 0 });
    expect(() => svc.resolveTemp({ tempOption: 0 }, 2)).toThrow();
  });
});

describe('商品选项：豆子归一', () => {
  it('两个豆名都配了才可选，默认豆①，且带上加价', () => {
    expect(svc.resolveBean(drink, shop, 1)).toEqual({ bean: 1, beanName: '拼配', beanExtra: 0 });
    expect(svc.resolveBean(drink, shop, 2)).toEqual({ bean: 2, beanName: '耶加雪菲', beanExtra: 400 });
  });

  it('只配了一个豆名 → 不构成二选一，记未选', () => {
    expect(svc.resolveBean(drink, { ...shop, bean2Name: '' }, undefined)).toEqual({ bean: 0, beanName: null, beanExtra: 0 });
  });

  it('商品没开豆子：传了豆子算数据过期', () => {
    expect(svc.resolveBean({ beanOption: 0 }, shop, undefined)).toEqual({ bean: 0, beanName: null, beanExtra: 0 });
    expect(() => svc.resolveBean({ beanOption: 0 }, shop, 2)).toThrow();
  });
});
