import { describe, expect, it } from 'vitest';
import { buildShopPayload } from './shopPayload';

describe('店铺设置保存 payload', () => {
  it('必须带上饮品选项 5 个字段（曾经整段漏发 → 保存成功但不生效）', () => {
    const p = buildShopPayload(
      { largeCupExtra: 300, bean1Name: '拼配', bean1Extra: 0, bean2Name: '耶加雪菲', bean2Extra: 400 },
      '10:00',
      '20:00',
    );
    expect(p.largeCupExtra).toBe(300);
    expect(p.bean1Name).toBe('拼配');
    expect(p.bean1Extra).toBe(0);
    expect(p.bean2Name).toBe('耶加雪菲');
    expect(p.bean2Extra).toBe(400);
  });

  it('豆名清空时提交 undefined，不能提交空串覆盖后端', () => {
    const p = buildShopPayload({ bean1Name: '   ', bean2Name: '' }, '10:00', '20:00');
    expect(p.bean1Name).toBeUndefined();
    expect(p.bean2Name).toBeUndefined();
  });

  it('数字缺省时给出后端能接受的默认值（金额 0 / 距离 null）', () => {
    const p = buildShopPayload({}, '10:00', '20:00');
    expect(p.largeCupExtra).toBe(0);
    expect(p.bean1Extra).toBe(0);
    expect(p.bean2Extra).toBe(0);
    expect(p.deliveryRadiusKm).toBeNull();
    expect(p.tableCount).toBe(0);
  });

  it('星期截止：填了原样提交，清空提交 null 让后端恢复 18:00 默认（不能 undefined，否则旧值清不掉）', () => {
    expect(buildShopPayload({ weekdayCutoff: '17:30' }, '10:00', '20:00').weekdayCutoff).toBe('17:30');
    expect(buildShopPayload({ weekdayCutoff: '' }, '10:00', '20:00').weekdayCutoff).toBeNull();
    expect(buildShopPayload({}, '10:00', '20:00').weekdayCutoff).toBeNull();
  });

  it('配送金额是「分」，submit 时不能再次乘 100（否则运费翻 100 倍）', () => {
    const p = buildShopPayload(
      { deliveryFeeWithin1: 300, deliveryFee1to3: 500, deliveryFeeFrom3: 800, minDeliveryAmount: 2000 },
      '10:00',
      '20:00',
    );
    expect(p.deliveryFeeWithin1).toBe(300);
    expect(p.deliveryFee1to3).toBe(500);
    expect(p.deliveryFeeFrom3).toBe(800);
    expect(p.minDeliveryAmount).toBe(2000);
  });
});
