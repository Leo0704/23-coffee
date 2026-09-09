import {
  netGoodsCents, earnPoints, bizIdOf, idempotencyKey, shouldResumeFulfill,
} from './membership.util';

describe('membership.util', () => {
  it('实付商品额 = 商品额 - 优惠，不为负', () => {
    expect(netGoodsCents(2800, 300)).toBe(2500);
    expect(netGoodsCents(100, 200)).toBe(0);
  });

  it('1 元 = 1 分：2800 分 → 28 积分', () => {
    expect(earnPoints(2800)).toBe(28);
    expect(earnPoints(99)).toBe(0);
    expect(earnPoints(0)).toBe(0);
  });

  it('bizId：组优先', () => {
    expect(bizIdOf({ orderId: 9, groupId: 3 })).toBe('group:3');
    expect(bizIdOf({ orderId: 9 })).toBe('9');
  });

  it('幂等键格式', () => {
    expect(idempotencyKey('order.paid', 'group:3', 1, 8)).toBe('order.paid:group:3:1:8');
  });

  it('result=3 仅同单补跑', () => {
    expect(shouldResumeFulfill({ result: 1, orderId: 1 }, { orderId: 1 })).toBe('done');
    expect(shouldResumeFulfill({ result: 3, orderId: 1 }, { orderId: 1 })).toBe('resume');
    expect(shouldResumeFulfill({ result: 3, orderId: 1 }, { orderId: 2 })).toBe('skip');
    expect(shouldResumeFulfill({ result: 3, groupId: 5 }, { groupId: 5 })).toBe('resume');
    expect(shouldResumeFulfill({ result: 3, groupId: 5 }, { groupId: 6 })).toBe('skip');
  });
});
// 注：纯函数追加测试（报价期算价）
import { quoteCalc, pointsToCents, centsToPoints } from './membership.util';

describe('quoteCalc（8.5 出厂口径）', () => {
  it('积分换算：100分=1元', () => {
    expect(pointsToCents(250)).toBe(200);
    expect(pointsToCents(0)).toBe(0);
    expect(centsToPoints(200)).toBe(200);
  });

  it('无任何优惠：原价', () => {
    const r = quoteCalc({ totalAmount: 2800, freightAmount: 0, memberPoints: 0, memberOccupied: 0 });
    expect(r.discountAmount).toBe(0);
    expect(r.finalAmount).toBe(2800);
  });

  it('等级折只打商品额，运费不折', () => {
    const r = quoteCalc({ totalAmount: 2800, freightAmount: 500, levelDiscountRate: 95, memberPoints: 0, memberOccupied: 0 });
    expect(r.levelOff).toBe(140); // 2800*5%
    expect(r.finalAmount).toBe(2800 + 500 - 140);
  });

  it('满减券：门槛不够不生效，够了整张减', () => {
    const c = { threshold: 3000, couponOffCents: 500, stackable: 1 };
    expect(quoteCalc({ totalAmount: 2800, freightAmount: 0, coupon: c, memberPoints: 0, memberOccupied: 0 }).couponOff).toBe(0);
    expect(quoteCalc({ totalAmount: 5000, freightAmount: 0, coupon: c, memberPoints: 0, memberOccupied: 0 }).couponOff).toBe(500);
  });

  it('券不减过折后商品额', () => {
    const c = { threshold: 0, couponOffCents: 5000, stackable: 1 };
    const r = quoteCalc({ totalAmount: 2000, freightAmount: 0, coupon: c, memberPoints: 0, memberOccupied: 0 });
    expect(r.couponOff).toBe(2000);
    expect(r.finalAmount).toBe(0);
  });

  it('积分抵现：基数是折券后剩余商品额，100分=1元，零头不参与', () => {
    // 商品 100 元，可用 350 积分（=3.5 元）→ 零头 50 分不参与，抵 3 元
    const r = quoteCalc({ totalAmount: 10000, freightAmount: 0, memberPoints: 350, memberOccupied: 0 });
    expect(r.pointsOff).toBe(300);
    expect(r.needPoints).toBe(300);
  });

  it('抵现比例 50%：300 元单最多抵 150 元', () => {
    const r = quoteCalc({ totalAmount: 30000, freightAmount: 0, memberPoints: 100000, memberOccupied: 0 });
    expect(r.pointsOff).toBe(15000);
  });

  it('封顶只砍积分：折+券可打穿 50%，但积分被压到 0', () => {
    // 商品 100 元，95 折(5元) + 无门槛券 50 元 → 优惠 55 元已超封顶线 50 元 → 积分抵现 0
    const c = { threshold: 0, couponOffCents: 5000, stackable: 1 };
    const r = quoteCalc({ totalAmount: 10000, freightAmount: 0, levelDiscountRate: 95, coupon: c, memberPoints: 10000, memberOccupied: 0 });
    expect(r.levelOff).toBe(500);
    expect(r.couponOff).toBe(5000);
    expect(r.pointsOff).toBe(0);
    expect(r.discountAmount).toBe(5500);
  });

  it('封顶部分占用：折+券 40 元后积分最多再抵 10 元', () => {
    const c = { threshold: 0, couponOffCents: 4000, stackable: 1 };
    const r = quoteCalc({ totalAmount: 10000, freightAmount: 0, coupon: c, memberPoints: 100000, memberOccupied: 0 });
    expect(r.pointsOff).toBe(1000); // 5000 封顶 - 4000 券
  });
});
