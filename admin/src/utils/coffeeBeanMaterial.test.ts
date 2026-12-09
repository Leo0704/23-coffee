import { describe, expect, it } from 'vitest';
import { isCoffeeBeanMaterialName } from './coffeeBeanMaterial';

describe('咖啡豆不进耗材', () => {
  it('咖啡豆相关名字一律拦', () => {
    for (const n of ['咖啡豆', '咖啡豆A', '拼配咖啡豆 1kg', 'Coffee Bean', 'coffee beans']) {
      expect(isCoffeeBeanMaterialName(n), n).toBe(true);
    }
  });

  it('豆奶/豆浆/红豆等真耗材不误伤', () => {
    for (const n of ['牛奶', '豆奶', '豆浆', '红豆', '纸杯', '', null, undefined]) {
      expect(isCoffeeBeanMaterialName(n), String(n)).toBe(false);
    }
  });
});
