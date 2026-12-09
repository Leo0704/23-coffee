/**
 * 咖啡豆不进耗材管理（与后端 MaterialService.isCoffeeBeanMaterialName 同口径）：
 * 不建耗材、不进商品配方、不在耗材列表/配方下拉出现。后端仍是最终拦截，前端只提前提示+遮住存量。
 * 只拦明确指向咖啡豆的名字，不误伤「豆奶 / 豆浆 / 红豆」。
 * 豆子品种选择（店铺设置里的豆名+加价、商品「顾客可选豆子」）是顾客选项，不受此限。
 */
export function isCoffeeBeanMaterialName(name: unknown): boolean {
  const n = String(name ?? '').trim();
  if (!n) return false;
  return n.includes('咖啡豆') || /coffee\s*beans?/i.test(n);
}

export const COFFEE_BEAN_MATERIAL_MSG = '咖啡豆不进耗材管理（豆子只在「店铺设置」里选品种/加价，不记库存、不扣料）';
