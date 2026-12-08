import {
  priceMemberOrder,
  freeCupUnitDiscount,
  accrueBudgetCents,
  pickWeightedPrize,
  prizeAmountCents,
} from './membership.pricing';

describe('会员定价口径（免费杯与立减互斥、运费不抵扣、应付不为负）', () => {
  const base = { isMember: true, goodsCents: 2000, freightCents: 500, cupCount: 0, cupDiscountCents: 0, orderOffCents: 200 };

  it('会员不用杯：减 2 元，运费照付', () => {
    const r = priceMemberOrder(base);
    expect(r.orderOffAppliedCents).toBe(200);
    expect(r.cupDiscountCents).toBe(0);
    expect(r.discountCents).toBe(200);
    expect(r.finalCents).toBe(2300); // 2000 + 500 - 200
  });

  it('会员用了免费杯：不再立减（互斥）', () => {
    const r = priceMemberOrder({ ...base, cupCount: 1, cupDiscountCents: 1500 });
    expect(r.orderOffAppliedCents).toBe(0);
    expect(r.cupDiscountCents).toBe(1500);
    expect(r.finalCents).toBe(1000); // 2000 + 500 - 1500
  });

  it('非会员：既无立减也没有免杯抵扣', () => {
    const r = priceMemberOrder({ ...base, isMember: false, cupCount: 1, cupDiscountCents: 1500 });
    expect(r.discountCents).toBe(0);
    expect(r.finalCents).toBe(2500);
  });

  it('立减不越过商品额，也不碰运费：1 元商品 + 5 元运费 → 只减 1 元', () => {
    const r = priceMemberOrder({ ...base, goodsCents: 100, freightCents: 500 });
    expect(r.orderOffAppliedCents).toBe(100);
    expect(r.finalCents).toBe(500);
  });

  it('商品额为 0 时不会出现负应付，也不倒找钱', () => {
    const r = priceMemberOrder({ ...base, goodsCents: 0, freightCents: 0, cupCount: 1, cupDiscountCents: 1500 });
    expect(r.finalCents).toBe(0);
    expect(r.discountCents).toBe(0);
  });

  it('免杯抵扣不超过商品额（运费不参与）', () => {
    const r = priceMemberOrder({ ...base, goodsCents: 1800, cupCount: 1, cupDiscountCents: 2500 });
    expect(r.cupDiscountCents).toBe(1800);
    expect(r.finalCents).toBe(500);
  });
});

describe('单杯抵扣与封顶', () => {
  it('低于封顶：按商品价免', () => {
    expect(freeCupUnitDiscount(1800, 3000)).toBe(1800);
  });
  it('高于封顶：只免封顶价', () => {
    expect(freeCupUnitDiscount(4200, 3000)).toBe(3000);
  });
  it('未配置封顶：整杯免', () => {
    expect(freeCupUnitDiscount(4200, null)).toBe(4200);
  });
  it('封顶填 0 = 不封顶（后台口径：0 表示不封顶）：整杯免', () => {
    expect(freeCupUnitDiscount(4200, 0)).toBe(4200);
  });
  it('封顶填负数也按不封顶：整杯免（不倒扣钱）', () => {
    expect(freeCupUnitDiscount(4200, -3000)).toBe(4200);
  });
});

describe('抽奖预算累加', () => {
  it('实付 20 元 × 毛利 60% × 提取 8% = 0.96 元 → 96 分', () => {
    expect(accrueBudgetCents(2000, 6000, 800)).toBe(96);
  });
  it('实付 100 元 → 4.8 元（480 分）', () => {
    expect(accrueBudgetCents(10000, 6000, 800)).toBe(480);
  });
  it('实付 0 元不产生预算', () => {
    expect(accrueBudgetCents(0, 6000, 800)).toBe(0);
  });
  it('比例越界会被夹到 0~100%', () => {
    expect(accrueBudgetCents(10000, 20000, 800)).toBe(800); // 毛利率夹到 100%：100 元 × 8% = 8 元
    expect(accrueBudgetCents(10000, -5, 800)).toBe(0);
  });
});

describe('按权重抽奖', () => {
  const prizes = [{ id: 1, weight: 10 }, { id: 2, weight: 3 }];
  it('落在第一个区间', () => {
    expect(pickWeightedPrize(prizes, 0)?.id).toBe(1);
    expect(pickWeightedPrize(prizes, 9.99)?.id).toBe(1);
  });
  it('落在第二个区间', () => {
    expect(pickWeightedPrize(prizes, 10)?.id).toBe(2);
    expect(pickWeightedPrize(prizes, 12.99)?.id).toBe(2);
  });
  it('权重和不足 100：剩余区间是谢谢参与', () => {
    expect(pickWeightedPrize(prizes, 13)).toBeNull();
    expect(pickWeightedPrize(prizes, 99)).toBeNull();
  });
  it('奖池为空或权重全 0：不中奖', () => {
    expect(pickWeightedPrize([], 0)).toBeNull();
    expect(pickWeightedPrize([{ id: 1, weight: 0 }], 0)).toBeNull();
  });
});

describe('奖品金额', () => {
  it('立减 = 固定金额', () => {
    expect(prizeAmountCents({ type: 0, amountCents: 200 }, 5000, 0)).toBe(200);
  });
  it('免单 = 该单实付，封顶生效', () => {
    expect(prizeAmountCents({ type: 1, capCents: 5000 }, 3000, 0)).toBe(3000);
    expect(prizeAmountCents({ type: 1, capCents: 1000 }, 3000, 0)).toBe(1000);
  });
  it('免单没拿到订单金额 → 0（不白送）', () => {
    expect(prizeAmountCents({ type: 1, capCents: 5000 }, 0, 0)).toBe(0);
  });
  it('神秘奖落在区间内且可到两端', () => {
    expect(prizeAmountCents({ type: 2, minCents: 100, maxCents: 2000 }, 0, 0)).toBe(100);
    expect(prizeAmountCents({ type: 2, minCents: 100, maxCents: 2000 }, 0, 0.999999)).toBe(2000);
    const mid = prizeAmountCents({ type: 2, minCents: 100, maxCents: 2000 }, 0, 0.5);
    expect(mid).toBeGreaterThanOrEqual(100);
    expect(mid).toBeLessThanOrEqual(2000);
  });
  it('谢谢参与 = 0', () => {
    expect(prizeAmountCents({ type: 3 }, 3000, 0)).toBe(0);
  });
});
