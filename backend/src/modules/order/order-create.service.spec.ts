/**
 * 混合单 0 元子单的建单行为单测（纯逻辑，不连数据库/微信）。
 *
 * 背景：create 里有一条「finalAmount === 0 → 直接视为已支付(status=2)」的分支。
 * createGroup 用 create 建子单，于是「免费杯/会员立减把某张子单抵到 0 元」时，
 * 那张子单会在组还挂着待付款的时候就被置成已付：
 *   1) cancelGroup 要求「组与全部子单都是待付款」→ 这个组永远取消不掉；
 *   2) 超时任务发现 paidSub>0 就整组跳过 → 也不会自动取消；
 *   3) 子单的库存/免费杯就一直挂着。
 * 这里钉死：
 *  - createGroup 建子单必须带 { silentCreate: true, skipZeroAutoPay: true }
 *  - create 收到 skipZeroAutoPay 时，0 元单保持 status=1（不置 2、不算已付、不发 order-paid）
 *  - 普通单/收银台 0 元单行为不变（仍然直接置 2 并出码）
 *  - 整组都是 0 元时由 activateGroupAsPaid 统一激活
 */
import { OrderCreateService } from './order-create.service';
import { isWeekdayPreorderOpen } from './order.helpers';
import { beijingNowParts } from '../../common/utils/beijing-time';
import { ErrorCode } from '../../common/enums/error-code.enum';

function makeSvc() {
  const tx: any = {
    // 建单：把 data 回带出来，方便断言 status/finalAmount 落的是什么
    order: { create: jest.fn(async ({ data }: any) => ({ id: 11, ...data })), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    orderStatusLog: { create: jest.fn().mockResolvedValue({}) },
    freeCup: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    orderGroup: { create: jest.fn() },
  };
  const prisma: any = {
    order: { create: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    orderStatusLog: { create: jest.fn().mockResolvedValue({}) },
    shop: {
      findUnique: jest.fn().mockResolvedValue({
        id: 1, status: 1, tableCount: 0, largeCupExtra: 0, bean1Name: '', bean2Name: '', bean1Extra: 0, bean2Extra: 0,
      }),
    },
    shopCapacityDaily: { findUnique: jest.fn().mockResolvedValue(null) },
    user: { findUnique: jest.fn().mockResolvedValue({ phoneEncrypted: 'enc', role: 0 }) },
    product: {
      findUnique: jest.fn().mockResolvedValue({
        id: 5, shopId: 1, isActive: 1, name: '美式', basePrice: 1500, mainImages: [], specType: 1, cupSize: 0,
        tempOption: 0, beanOption: 0, stock: null, freeCupEligible: 0, categoryRel: { preorder: 0, isActive: 1 },
      }),
    },
    $transaction: jest.fn(async (fn: any) => fn(tx)),
  };
  const queue: any = { enqueueNotify: jest.fn() };
  const delivery: any = { calc: jest.fn() };
  const stock: any = { deductInTx: jest.fn().mockResolvedValue(true) };
  const membership: any = { onOrderPaid: jest.fn().mockResolvedValue(undefined) };
  const svc = new OrderCreateService(prisma, queue, delivery, stock, membership);
  return { svc, prisma, tx, queue, membership, stock };
}

const DTO = {
  shopId: 1,
  pickupDate: '2026-12-10',
  deliveryType: 1,
  serveType: 2,
  items: [{ productId: 5, qty: 1 }],
};

const PREV_FREE = {
  totalAmount: 1500, freightAmount: 0, discountAmount: 1500, finalAmount: 0,
  isMember: true, freeCupCount: 0, freeCupDiscountCents: 0, orderOffAppliedCents: 0,
  freeCupsAvailable: 0, memberOrderOffCents: 0, freeCupCapCents: 0,
};

describe('create：0 元单是否自动置为已付款', () => {
  it('skipZeroAutoPay（组合单子单）→ 保持 status=1，不置 2、不发 order-paid', async () => {
    const { svc, prisma, tx, queue } = makeSvc();
    jest.spyOn(svc, 'preview').mockResolvedValue(PREV_FREE as any);

    const r = await svc.create(7, DTO, { silentCreate: true, skipZeroAutoPay: true });

    expect(tx.order.create).toHaveBeenCalledTimes(1);
    expect(tx.order.create.mock.calls[0][0].data.status).toBe(1);
    expect(tx.order.create.mock.calls[0][0].data.finalAmount).toBe(0);
    // 关键：没有那条 status 1→2 的自动付款更新（事务内外都没有）
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(queue.enqueueNotify).not.toHaveBeenCalled();
    expect(r).toMatchObject({ orderId: 11, finalAmount: 0 });
  });

  it('普通单 0 元（不传 skipZeroAutoPay）→ 仍然直接置 2 并出取货码，行为不变', async () => {
    const { svc, prisma, tx, queue, membership } = makeSvc();
    jest.spyOn(svc, 'preview').mockResolvedValue(PREV_FREE as any);

    await svc.create(7, DTO);

    // 自动付款已挪进建单事务：事务内外都不会再有“另开一次 update”的窗口
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(tx.order.updateMany).toHaveBeenCalledTimes(1);
    const upd = tx.order.updateMany.mock.calls[0][0];
    expect(upd.where).toEqual({ id: 11, status: 1 });
    expect(upd.data).toMatchObject({ status: 2, paidAmount: 0, payMethod: 0 });
    expect(tx.orderStatusLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ toStatus: 2, note: 'free-order' }) }),
    );
    expect(membership.onOrderPaid).toHaveBeenCalledWith(11);
    expect(queue.enqueueNotify).toHaveBeenCalledWith({ type: 'order-paid', orderId: 11 });
  });
});

function makeGroupDeps() {
  const cancelSubForRollback = jest.fn().mockResolvedValue(undefined);
  const activateGroupAsPaid = jest.fn().mockResolvedValue(undefined);
  return { cancelSubForRollback, activateGroupAsPaid };
}

const GROUP_DTO = {
  shopId: 1,
  pickupDate: '2026-12-10',
  deliveryType: 1,
  serveType: 2,
  items: [
    { productId: 5, qty: 1, pickupTimeStart: '10:00', pickupTimeEnd: '10:30' },
    { productId: 5, qty: 1, pickupTimeStart: '14:00', pickupTimeEnd: '14:30' },
  ],
};

describe('createGroup：子单建单参数与 0 元组激活', () => {
  it('逐子单调 create 时带 { silentCreate: true, skipZeroAutoPay: true }', async () => {
    const { svc, prisma, queue } = makeSvc();
    const txGroup: any = {
      orderGroup: {
        create: jest.fn(async () => ({ id: 9, groupNo: 'G9', goodsAmount: 1500, freightAmount: 0, discountAmount: 0, finalAmount: 1500 })),
      },
      order: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    prisma.$transaction.mockImplementation(async (fn: any) => fn(txGroup));
    // 模拟「第二张子单被会员权益抵到 0 元」
    const createSpy = jest.spyOn(svc, 'create')
      .mockResolvedValueOnce({ orderId: 21, orderNo: 'O21', totalAmount: 1500, freightAmount: 0, discountAmount: 1500, finalAmount: 0 } as any)
      .mockResolvedValueOnce({ orderId: 22, orderNo: 'O22', totalAmount: 1500, freightAmount: 0, discountAmount: 0, finalAmount: 1500 } as any);
    const deps = makeGroupDeps();

    const r = await svc.createGroup(7, GROUP_DTO, deps as any);

    expect(createSpy).toHaveBeenCalledTimes(2);
    for (const call of createSpy.mock.calls) {
      expect(call[2]).toEqual({ silentCreate: true, skipZeroAutoPay: true });
    }
    expect(r).toMatchObject({ groupId: 9, finalAmount: 1500 });
    expect(deps.activateGroupAsPaid).not.toHaveBeenCalled();
    expect(queue.enqueueNotify).toHaveBeenCalledWith({ type: 'order-created', orderId: 21 });
  });

  it('整组都是 0 元 → 建组提交后调 activateGroupAsPaid 统一激活全组', async () => {
    const { svc, prisma } = makeSvc();
    const txGroup: any = {
      orderGroup: {
        create: jest.fn(async () => ({ id: 9, groupNo: 'G9', goodsAmount: 3000, freightAmount: 0, discountAmount: 3000, finalAmount: 0 })),
      },
      order: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    prisma.$transaction.mockImplementation(async (fn: any) => fn(txGroup));
    jest.spyOn(svc, 'create')
      .mockResolvedValueOnce({ orderId: 21, orderNo: 'O21', totalAmount: 1500, freightAmount: 0, discountAmount: 1500, finalAmount: 0 } as any)
      .mockResolvedValueOnce({ orderId: 22, orderNo: 'O22', totalAmount: 1500, freightAmount: 0, discountAmount: 1500, finalAmount: 0 } as any);
    const deps = makeGroupDeps();

    await svc.createGroup(7, GROUP_DTO, deps as any);

    expect(deps.activateGroupAsPaid).toHaveBeenCalledWith(9, 0, null);
  });
});

/**
 * 收银台散客单「不吃会员权益」单测。
 *
 * 现象（改前）：没选顾客的现金单挂到 shop.bakerId（店主）名下，preview 按店主的
 * memberLevel 打折 → 收银台按原价收现金，账面 finalAmount 更低，每单白送一次立减。
 * 这里钉死：skipMemberBenefits=true 时 isMember 恒 false、免费杯/立减都不算；
 * 不传时行为不变（仍按会员价），顾客自助单不受影响。
 */
function makePreviewSvc(member = true) {
  const prisma: any = {
    shop: {
      findUnique: jest.fn().mockResolvedValue({
        id: 1, status: 1, tableCount: 0, largeCupExtra: 0,
        bean1Name: '', bean2Name: '', bean1Extra: 0, bean2Extra: 0, minDeliveryAmount: 0,
      }),
    },
    shopCapacityDaily: { findUnique: jest.fn().mockResolvedValue(null) },
    product: {
      // assertWeekdaySale 用：没有甜品分类就不查 weekday
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({
        id: 5, shopId: 1, isActive: 1, name: '美式', basePrice: 1500, mainImages: [], specType: 1, cupSize: 0,
        tempOption: 0, beanOption: 0, stock: null, freeCupEligible: 0,
        categoryRel: { preorder: 0, isActive: 1, id: 3, parentId: null },
      }),
    },
    category: { findMany: jest.fn().mockResolvedValue([]) },
    address: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const membership: any = {
    getMemberConfig: jest.fn().mockResolvedValue({ off: 300, cupCap: 2000 }),
    isMember: jest.fn().mockResolvedValue(member),
    countFreeCups: jest.fn().mockResolvedValue(0),
    onOrderPaid: jest.fn(),
  };
  const svc = new OrderCreateService(prisma, { enqueueNotify: jest.fn() } as any, { calc: jest.fn() } as any, { deductInTx: jest.fn() } as any, membership);
  return { svc, prisma, membership };
}

/** 现做单基准日期：北京历日今天（进程 TZ 可能是 UTC，不能用本地 getFullYear） */
function todayDto(extra: any = {}) {
  return {
    shopId: 1,
    pickupDate: beijingNowParts(new Date()).dateStr,
    deliveryType: 1,
    serveType: 2,
    items: [{ productId: 5, qty: 1 }],
    ...extra,
  };
}

describe('preview：星期供应按取餐日（可提前订到该星期几）', () => {
  const plusDays = (n: number) => {
    const p = beijingNowParts(new Date());
    const d = new Date(Date.UTC(p.year, p.month - 1, p.day + n));
    return {
      dateStr: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`,
      dow: d.getUTCDay(),
    };
  };
  const weekdaySvc = (weekday: number) => {
    const { svc, prisma } = makePreviewSvc(false);
    prisma.product.findUnique.mockResolvedValue({
      id: 5, shopId: 1, isActive: 1, name: '周三甜品', basePrice: 1500, mainImages: [], specType: 1, cupSize: 0,
      tempOption: 0, beanOption: 0, stock: 10, stockMode: 2, preorder: 0, freeCupEligible: 0, contactOnly: 0,
      categoryRel: { preorder: 0, weekday, isActive: 1, id: 20, parentId: null, memberOffEligible: 1 },
    });
    prisma.product.findMany.mockResolvedValue([{ id: 5, categoryId: 20 }]);
    prisma.category.findMany.mockResolvedValue([{ id: 20, name: '周三甜品', weekday }]);
    return svc;
  };

  it('现做星期品：今天下单、取餐日=+2 且命中星期几 → 放行', async () => {
    const target = plusDays(2);
    const svc = weekdaySvc(target.dow);
    const r: any = await svc.preview(7, todayDto({ pickupDate: target.dateStr }));
    expect(r.finalAmount).toBe(1500);
  });

  it('现做星期品：取餐日星期不匹配 → 拒并提示换到供应日', async () => {
    const target = plusDays(2);
    const svc = weekdaySvc((target.dow + 1) % 7);
    await expect(svc.preview(7, todayDto({ pickupDate: target.dateStr }))).rejects.toThrow(/取货/);
  });

  it('非星期现做品：+2 取餐放行（统一 7 天窗），+8 拒', async () => {
    const { svc } = makePreviewSvc(false);
    const r: any = await svc.preview(7, todayDto({ pickupDate: plusDays(2).dateStr }));
    expect(r.finalAmount).toBe(1500);
    await expect(svc.preview(7, todayDto({ pickupDate: plusDays(8).dateStr }))).rejects.toThrow(/最多提前 7 天/);
  });
});

describe('preview：星期品预约截止（取货日前一天 18:00）', () => {
  // 北京周一 2026-12-14 17:59 = UTC 09:59；18:01 = UTC 10:01。取货日周二 2026-12-15（getUTCDay=2）
  const MON_1759_BJ = new Date('2026-12-14T09:59:00Z');
  const MON_1801_BJ = new Date('2026-12-14T10:01:00Z');
  const TUE = '2026-12-15';

  it('纯函数：截止前一刻开窗，截止时刻起关窗；自定义截止点同样生效', () => {
    expect(isWeekdayPreorderOpen(TUE, MON_1759_BJ, '18:00')).toBe(true);
    expect(isWeekdayPreorderOpen(TUE, new Date('2026-12-14T10:00:00Z'), '18:00')).toBe(false);
    expect(isWeekdayPreorderOpen(TUE, MON_1801_BJ, '18:00')).toBe(false);
    expect(isWeekdayPreorderOpen(TUE, new Date('2026-12-13T10:00:00Z'), '18:00')).toBe(true);
    expect(isWeekdayPreorderOpen(TUE, new Date('2026-12-15T02:00:00Z'), '18:00')).toBe(true);
    expect(isWeekdayPreorderOpen(TUE, MON_1759_BJ, '12:00')).toBe(false);
    expect(isWeekdayPreorderOpen(TUE, MON_1759_BJ, undefined)).toBe(true);
  });

  it('下单校验：周一 17:59 订周二甜品放行；18:01 拒并提示已截止', async () => {
    const svcSetup = () => {
      const { svc: s, prisma } = makePreviewSvc(false);
      prisma.shop.findUnique.mockResolvedValue({
        id: 1, status: 1, tableCount: 0, largeCupExtra: 0, bean1Name: '', bean2Name: '', bean1Extra: 0, bean2Extra: 0,
        minDeliveryAmount: 0, weekdayCutoff: '18:00', pickupStart: undefined, pickupEnd: undefined,
      });
      prisma.product.findUnique.mockResolvedValue({
        id: 5, shopId: 1, isActive: 1, name: '周二甜品', basePrice: 1500, mainImages: [], specType: 1, cupSize: 0,
        tempOption: 0, beanOption: 0, stock: 10, stockMode: 2, preorder: 0, freeCupEligible: 0, contactOnly: 0,
        categoryRel: { preorder: 0, weekday: 2, isActive: 1, id: 21, parentId: 7, memberOffEligible: 0 },
      });
      prisma.product.findMany.mockResolvedValue([{ id: 5, categoryId: 21 }]);
      prisma.category.findMany.mockResolvedValue([{ id: 21, name: '周二', weekday: 2 }]);
      return s;
    };
    jest.useFakeTimers();
    try {
      jest.setSystemTime(MON_1759_BJ);
      const ok: any = await svcSetup().preview(7, { shopId: 1, pickupDate: TUE, deliveryType: 1, serveType: 2, items: [{ productId: 5, qty: 1 }] });
      expect(ok.finalAmount).toBe(1500);
      jest.setSystemTime(MON_1801_BJ);
      await expect(svcSetup().preview(7, { shopId: 1, pickupDate: TUE, deliveryType: 1, serveType: 2, items: [{ productId: 5, qty: 1 }] })).rejects.toThrow(/预约已截止/);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('preview：每杯立减 / 大分类开关 / 免费杯那杯不减', () => {
  it('会员买 3 杯：每杯各减 300，共减 900（旧版整单只减 300）', async () => {
    const { svc } = makePreviewSvc(true);
    const r: any = await svc.preview(7, todayDto({ items: [{ productId: 5, qty: 3 }] }));
    expect(r.totalAmount).toBe(4500);
    expect(r.memberOffCups).toBe(3);
    expect(r.orderOffAppliedCents).toBe(900);
    expect(r.finalAmount).toBe(3600);
  });

  it('大分类关闭会员立减（甜品）：3 杯一分不减', async () => {
    const { svc, prisma } = makePreviewSvc(true);
    prisma.product.findUnique.mockResolvedValue({
      id: 5, shopId: 1, isActive: 1, name: '提拉米苏', basePrice: 1500, mainImages: [], specType: 1, cupSize: 0,
      tempOption: 0, beanOption: 0, stock: null, freeCupEligible: 0,
      categoryRel: { preorder: 0, isActive: 1, id: 20, parentId: 7, memberOffEligible: 1 },
    });
    prisma.category.findMany.mockResolvedValue([{ id: 7, memberOffEligible: 0 }]);

    const r: any = await svc.preview(7, todayDto({ items: [{ productId: 5, qty: 3 }] }));
    expect(r.memberOffCups).toBe(0);
    expect(r.orderOffAppliedCents).toBe(0);
    expect(r.finalAmount).toBe(4500);
  });

  it('3 杯里 1 杯用免费杯：免掉那杯不减，剩 2 杯各减 300（不倒贴）', async () => {
    const { svc, prisma, membership } = makePreviewSvc(true);
    membership.countFreeCups.mockResolvedValue(1);
    prisma.product.findUnique.mockResolvedValue({
      id: 5, shopId: 1, isActive: 1, name: '美式', basePrice: 1500, mainImages: [], specType: 1, cupSize: 0,
      tempOption: 0, beanOption: 0, stock: null, freeCupEligible: 1,
      categoryRel: { preorder: 0, isActive: 1, id: 3, parentId: null, memberOffEligible: 1 },
    });

    const r: any = await svc.preview(7, todayDto({ items: [{ productId: 5, qty: 3, freeCup: true }] }));
    expect(r.freeCupCount).toBe(1);
    expect(r.freeCupDiscountCents).toBe(1500); // 单价 15 元，封顶 20 元 → 整杯免
    expect(r.memberOffCups).toBe(2);
    expect(r.orderOffAppliedCents).toBe(600);
    expect(r.finalAmount).toBe(2400); // 4500 - 1500 - 600
  });

  it('固定库存为 0：preview 直接拒绝，别让顾客走到支付才失败', async () => {
    const { svc, prisma } = makePreviewSvc(true);
    prisma.product.findUnique.mockResolvedValue({
      id: 5, shopId: 1, isActive: 1, name: '可露丽', basePrice: 1500, mainImages: [], specType: 1, cupSize: 0,
      tempOption: 0, beanOption: 0, stock: 0, freeCupEligible: 0,
      categoryRel: { preorder: 0, isActive: 1, id: 3, parentId: null },
    });

    await expect(svc.preview(7, todayDto())).rejects.toMatchObject({ code: ErrorCode.STOCK_INSUFFICIENT });
  });
});

describe('preview：非会员「入会能省多少」只展示不扣减', () => {
  it('3 杯可免单饮品：入会首杯免 1 杯 + 其余 2 杯立减，应付不变', async () => {
    const { svc, prisma } = makePreviewSvc(false);
    prisma.product.findUnique.mockResolvedValue({
      id: 5, shopId: 1, isActive: 1, name: '美式', basePrice: 1500, mainImages: [], specType: 1, cupSize: 0,
      tempOption: 0, beanOption: 0, stock: null, freeCupEligible: 1,
      categoryRel: { preorder: 0, isActive: 1, id: 3, parentId: null, memberOffEligible: 1 },
    });
    const r: any = await svc.preview(7, todayDto({ items: [{ productId: 5, qty: 3 }] }));
    expect(r.isMember).toBe(false);
    expect(r.finalAmount).toBe(4500); // 不影响实际应付
    expect(r.memberWouldSaveCupCents).toBe(1500);
    expect(r.memberWouldSaveOffCents).toBe(600);
    expect(r.memberWouldSaveCents).toBe(2100);
  });

  it('会员 / 收银台散客单：不算入会能省', async () => {
    const a: any = await makePreviewSvc(true).svc.preview(7, todayDto());
    expect(a.memberWouldSaveCents).toBe(0);
    const b: any = await makePreviewSvc(false).svc.preview(7, todayDto(), { skipMemberBenefits: true });
    expect(b.memberWouldSaveCents).toBe(0);
  });
});

describe('preview：收银台散客单不吃会员权益（skipMemberBenefits）', () => {
  it('不传 opts → 仍是会员价（顾客自助单行为不变）', async () => {
    const { svc } = makePreviewSvc(true);
    const r: any = await svc.preview(7, todayDto());
    expect(r.isMember).toBe(true);
    expect(r.totalAmount).toBe(1500);
    expect(r.discountAmount).toBe(300); // 每杯立减 300
    expect(r.finalAmount).toBe(1200);
    expect(r.orderOffAppliedCents).toBe(300);
  });

  it('skipMemberBenefits=true → isMember=false、无立减，应收=商品原价', async () => {
    const { svc, membership } = makePreviewSvc(true);
    const r: any = await svc.preview(7, todayDto(), { skipMemberBenefits: true });
    expect(r.isMember).toBe(false);
    expect(r.discountAmount).toBe(0);
    expect(r.orderOffAppliedCents).toBe(0);
    expect(r.finalAmount).toBe(1500);
    expect(r.freeCupsAvailable).toBe(0);
    // 连会员身份都不去查（不能靠店主等级打折，也不消耗店主免费杯）
    expect(membership.isMember).not.toHaveBeenCalled();
  });

  it('skipMemberBenefits=true 时行上的 freeCup 不核销也不报「免费名额用完了」', async () => {
    const { svc, membership } = makePreviewSvc(true);
    const dto = todayDto({ items: [{ productId: 5, qty: 1, freeCup: true }] });
    const r: any = await svc.preview(7, dto, { skipMemberBenefits: true });
    expect(r.isMember).toBe(false);
    expect(r.freeCupCount).toBe(0);
    expect(r.freeCupDiscountCents).toBe(0);
    expect(r.finalAmount).toBe(1500);
    expect(membership.countFreeCups).not.toHaveBeenCalled();
  });

  it('create 传 skipMemberBenefits → 透传给内部 preview（账面与试算同口径）', async () => {
    const { svc, tx } = makeSvc();
    const pv = jest.spyOn(svc, 'preview').mockResolvedValue({ ...PREV_FREE, isMember: false, discountAmount: 0, finalAmount: 1500 } as any);

    await svc.create(7, DTO, { paidByAdmin: true, skipMemberBenefits: true });

    expect(pv).toHaveBeenCalledWith(7, DTO, { skipMemberBenefits: true, skipShopCheck: false });
    expect(tx.order.create.mock.calls[0][0].data.finalAmount).toBe(1500);
  });
});

describe('previewGroup：组级应收必须等于各子单折后应付之和', () => {
  it('会员优惠不被丢掉：finalAmount = Σ子单 finalAmount，discountAmount = 商品+运费−折后', async () => {
    const { svc } = makePreviewSvc(true);
    const spy = jest.spyOn(svc, 'preview')
      .mockResolvedValueOnce({
        totalAmount: 1000, freightAmount: 0, discountAmount: 300, finalAmount: 700,
        isMember: true, freeCupCount: 0, freeCupDiscountCents: 0, orderOffAppliedCents: 300,
        memberOffCups: 1, freeCupsAvailable: 1, memberOrderOffCents: 300, freeCupCapCents: 2000,
      } as any)
      .mockResolvedValueOnce({
        totalAmount: 2000, freightAmount: 500, discountAmount: 600, finalAmount: 1900,
        isMember: true, freeCupCount: 1, freeCupDiscountCents: 300, orderOffAppliedCents: 300,
        memberOffCups: 1, freeCupsAvailable: 1, memberOrderOffCents: 300, freeCupCapCents: 2000,
      } as any);

    const r: any = await svc.previewGroup(7, {
      shopId: 1, deliveryType: 1, serveType: 2,
      items: [
        { productId: 5, qty: 1, pickupDate: '2026-12-10', pickupTimeStart: '10:00' },
        { productId: 5, qty: 1, pickupDate: '2026-12-11', pickupTimeStart: '10:00' },
      ],
    });

    expect(spy).toHaveBeenCalledTimes(2);
    expect(r.finalAmount).toBe(2600); // 700 + 1900，不是 3000 + 500
    expect(r.discountAmount).toBe(900); // 3000 + 500 − 2600
    expect(r.freeCupCount).toBe(1);
    expect(r.freeCupDiscountCents).toBe(300);
    expect(r.orderOffAppliedCents).toBe(600);
    expect(r.ok).toBe(true);
  });

  it('免费杯跨子单不重复计数：可用 1 张、两子单各标 1 张 → 组试算判失败而非报低价', async () => {
    const { svc } = makePreviewSvc(true);
    const oneCupSub = {
      totalAmount: 2000, freightAmount: 0, discountAmount: 2000, finalAmount: 0,
      isMember: true, freeCupCount: 1, freeCupDiscountCents: 2000, orderOffAppliedCents: 0,
      memberOffCups: 0, freeCupsAvailable: 1, memberOrderOffCents: 300, freeCupCapCents: 2000,
    };
    jest.spyOn(svc, 'preview').mockResolvedValue(oneCupSub as any).mockResolvedValue(oneCupSub as any);
    const r: any = await svc.previewGroup(7, {
      shopId: 1, deliveryType: 1, serveType: 2,
      items: [
        { productId: 5, qty: 1, pickupDate: '2026-12-10', pickupTimeStart: '10:00', freeCup: true },
        { productId: 5, qty: 1, pickupDate: '2026-12-11', pickupTimeStart: '10:00', freeCup: true },
      ],
    });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('免费名额用完了');
    expect(r.freeCupCount).toBe(1); // 只计第一单（预算内那张），不累加到 2
    expect(r.finalAmount).toBe(0); // 第一单全免 0；第二单未计入
  });
});

describe('预约单不占到店现货（B 口径）', () => {
  const tomorrow = () => {
    const d = new Date(Date.now() + 86400000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const preorderProduct: any = {
    id: 5, shopId: 1, isActive: 1, name: '测试蛋糕', basePrice: 8800, mainImages: [], specType: 1, cupSize: 0,
    tempOption: 0, beanOption: 0, stock: 0, preorder: 1, stockMode: 2, freeCupEligible: 0, contactOnly: 0,
    categoryRel: { preorder: 1, isActive: 1, id: 20, parentId: null, memberOffEligible: 0 },
  };

  it('preview：预约商品 stock=0 仍可下单（不报售罄）', async () => {
    const { svc, prisma } = makePreviewSvc(true);
    prisma.product.findUnique.mockResolvedValue(preorderProduct);
    const r: any = await svc.preview(7, {
      shopId: 1, pickupDate: tomorrow(), deliveryType: 1, serveType: 2,
      items: [{ productId: 5, qty: 1 }],
    });
    expect(r.finalAmount).toBe(8800);
  });

  it('create：预约商品不扣 stock，明细记 stockDeducted=0', async () => {
    const { svc, prisma, tx, stock } = makeSvc();
    jest.spyOn(svc, 'preview').mockResolvedValue({
      totalAmount: 8800, freightAmount: 0, discountAmount: 0, finalAmount: 8800,
      isMember: false, freeCupCount: 0, freeCupDiscountCents: 0, orderOffAppliedCents: 0,
      memberOffCups: 0, freeCupsAvailable: 0, memberOrderOffCents: 0, freeCupCapCents: 0,
    } as any);
    prisma.product.findUnique.mockResolvedValue(preorderProduct);

    await svc.create(7, {
      shopId: 1, pickupDate: tomorrow(), deliveryType: 1, serveType: 2,
      items: [{ productId: 5, qty: 1 }],
    });

    expect(stock.deductInTx).not.toHaveBeenCalled();
    expect(tx.order.create.mock.calls[0][0].data.items.create[0]).toMatchObject({
      productId: 5, qty: 1, stockDeducted: 0,
    });
  });
});

describe('统一预订窗口（最多提前 7 天）', () => {
  // 北京历日 +n 天（进程 TZ 可能是 UTC，不能用本地日期）
  const dayAfter = (n: number) => {
    const p = beijingNowParts(new Date());
    const d = new Date(Date.UTC(p.year, p.month - 1, p.day + n));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  };
  const instantDto = (date: string, extra: any = {}) => ({
    shopId: 1, pickupDate: date, deliveryType: 1, serveType: 2,
    items: [{ productId: 5, qty: 1, pickupTimeStart: '10:00' }],
    ...extra,
  });

  it('preview：现做商品明天取餐可试算（带时段）', async () => {
    const { svc } = makePreviewSvc(false);
    const r: any = await svc.preview(7, instantDto(dayAfter(1)));
    expect(r.finalAmount).toBe(1500);
  });

  it('preview：现做商品后天放行（统一窗），第 8 天拒', async () => {
    const { svc } = makePreviewSvc(false);
    const r: any = await svc.preview(7, instantDto(dayAfter(2)));
    expect(r.finalAmount).toBe(1500);
    await expect(svc.preview(7, instantDto(dayAfter(8)))).rejects.toThrow('最多提前 7 天预订');
  });

  it('preview：现做商品明天单 stock=0 不报今日售罄，今天单照拦', async () => {
    const { svc, prisma } = makePreviewSvc(false);
    prisma.product.findUnique.mockResolvedValue({
      id: 5, shopId: 1, isActive: 1, name: '美式', basePrice: 1500, mainImages: [], specType: 1, cupSize: 0,
      tempOption: 0, beanOption: 0, stock: 0, freeCupEligible: 0,
      categoryRel: { preorder: 0, isActive: 1, id: 3, parentId: null },
    });
    const r: any = await svc.preview(7, instantDto(dayAfter(1)));
    expect(r.finalAmount).toBe(1500);
    await expect(svc.preview(7, instantDto(beijingNowParts(new Date()).dateStr, { items: [{ productId: 5, qty: 1 }] })))
      .rejects.toThrow('今日已售罄');
  });

  it('create：现做商品明天单不扣今日库存，明细记 stockDeducted=0', async () => {
    const { svc, prisma, tx, stock } = makeSvc();
    jest.spyOn(svc, 'preview').mockResolvedValue({
      totalAmount: 1500, freightAmount: 0, discountAmount: 0, finalAmount: 1500,
      isMember: false, freeCupCount: 0, freeCupDiscountCents: 0, orderOffAppliedCents: 0,
      memberOffCups: 0, freeCupsAvailable: 0, memberOrderOffCents: 0, freeCupCapCents: 0,
    } as any);
    prisma.product.findUnique.mockResolvedValue({
      id: 5, shopId: 1, isActive: 1, name: '美式', basePrice: 1500, mainImages: [], specType: 1, cupSize: 0,
      tempOption: 0, beanOption: 0, stock: 5, freeCupEligible: 0,
      categoryRel: { preorder: 0, isActive: 1 },
    });

    await svc.create(7, {
      shopId: 1, pickupDate: dayAfter(1), deliveryType: 1, serveType: 2,
      items: [{ productId: 5, qty: 1, pickupTimeStart: '10:00' }],
    });

    expect(stock.deductInTx).not.toHaveBeenCalled();
    expect(tx.order.create.mock.calls[0][0].data.items.create[0]).toMatchObject({
      productId: 5, qty: 1, stockDeducted: 0,
    });
  });
});
