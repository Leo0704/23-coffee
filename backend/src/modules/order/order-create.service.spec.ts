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
import { beijingNowParts } from '../../common/utils/beijing-time';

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
    user: { findUnique: jest.fn().mockResolvedValue({ phoneEncrypted: 'enc', role: 0 }) },
    product: {
      findUnique: jest.fn().mockResolvedValue({
        id: 5, isActive: 1, name: '美式', basePrice: 1500, mainImages: [], specType: 1, cupSize: 0,
        tempOption: 0, beanOption: 0, stock: null, freeCupEligible: 0, categoryRel: { preorder: 0 },
      }),
    },
    $transaction: jest.fn(async (fn: any) => fn(tx)),
  };
  const queue: any = { enqueueNotify: jest.fn() };
  const delivery: any = { calc: jest.fn() };
  const material: any = { deductForOrder: jest.fn().mockResolvedValue(undefined) };
  const stock: any = { deductInTx: jest.fn().mockResolvedValue(true) };
  const membership: any = { onOrderPaid: jest.fn().mockResolvedValue(undefined) };
  const svc = new OrderCreateService(prisma, queue, delivery, material, stock, membership);
  return { svc, prisma, tx, queue, material, membership };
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
    // 关键：没有那条 status 1→2 的自动付款更新
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(queue.enqueueNotify).not.toHaveBeenCalled();
    expect(r).toMatchObject({ orderId: 11, finalAmount: 0 });
  });

  it('普通单 0 元（不传 skipZeroAutoPay）→ 仍然直接置 2 并出取货码，行为不变', async () => {
    const { svc, prisma, queue, material, membership } = makeSvc();
    jest.spyOn(svc, 'preview').mockResolvedValue(PREV_FREE as any);

    await svc.create(7, DTO);

    expect(prisma.order.updateMany).toHaveBeenCalledTimes(1);
    const upd = prisma.order.updateMany.mock.calls[0][0];
    expect(upd.where).toEqual({ id: 11, status: 1 });
    expect(upd.data).toMatchObject({ status: 2, paidAmount: 0, payMethod: 0 });
    expect(prisma.orderStatusLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ toStatus: 2, note: 'free-order' }) }),
    );
    expect(material.deductForOrder).toHaveBeenCalledWith(11);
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
        id: 5, isActive: 1, name: '美式', basePrice: 1500, mainImages: [], specType: 1, cupSize: 0,
        tempOption: 0, beanOption: 0, stock: null, freeCupEligible: 0,
        categoryRel: { preorder: 0, id: 3, parentId: null },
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
  const svc = new OrderCreateService(prisma, { enqueueNotify: jest.fn() } as any, { calc: jest.fn() } as any, { deductForOrder: jest.fn() } as any, { deductInTx: jest.fn() } as any, membership);
  return { svc, prisma, membership };
}

/** 现做单必须当天取：用北京历日今天（进程 TZ 可能是 UTC，不能用本地 getFullYear） */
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

describe('preview：收银台散客单不吃会员权益（skipMemberBenefits）', () => {
  it('不传 opts → 仍是会员价（顾客自助单行为不变）', async () => {
    const { svc } = makePreviewSvc(true);
    const r: any = await svc.preview(7, todayDto());
    expect(r.isMember).toBe(true);
    expect(r.totalAmount).toBe(1500);
    expect(r.discountAmount).toBe(300); // 每单立减 300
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

  it('skipMemberBenefits=true 时行上的 freeCup 不核销也不报「免费杯数量不足」', async () => {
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

    expect(pv).toHaveBeenCalledWith(7, DTO, { skipMemberBenefits: true });
    expect(tx.order.create.mock.calls[0][0].data.finalAmount).toBe(1500);
  });
});
