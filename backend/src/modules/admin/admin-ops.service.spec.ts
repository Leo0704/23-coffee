/**
 * 后台运营域单测（假 prisma，不开真库）。
 *
 * 小店不做退款（店主拍板）：原「整组撤销余额组合单」用例已随
 * AdminOpsService.voidBalanceOrder / voidGroupBalanceOrder 一并下线，不留死引用。
 * 现只钉收银台试算/建单的会员权益口径。
 */
import { AdminOpsService } from './admin-ops.service';
import { ErrorCode } from '../../common/enums/error-code.enum';

/**
 * 收银台试算/建单的会员权益口径（改前 bug）：
 * 没选顾客的现金单挂 shop.bakerId（店主）名下，preview 会按店主会员等级打折
 * → 收银台按原价收现金、账面 finalAmount 更低，每单白送一次立减。
 * 这里钉死：散客单 create/preview 都带 skipMemberBenefits=true；指定顾客照旧享受。
 */
function makeCashierSvc(opts: { shop?: any; user?: any } = {}) {
  const prisma: any = {
    shop: {
      findFirst: jest.fn(async () => ('shop' in opts ? opts.shop : { id: 1, status: 1, bakerId: 50 })),
    },
    user: { findUnique: jest.fn(async () => opts.user ?? null) },
  };
  const order: any = {
    preview: jest.fn(async () => ({ finalAmount: 1500, isMember: false })),
    create: jest.fn(async () => ({ orderId: 101, orderNo: 'O101', finalAmount: 1500 })),
  };
  const svc = new AdminOpsService(prisma, {} as any, order, {} as any);
  return { svc, prisma, order };
}

const CASH_DTO = { items: [{ productId: 5, qty: 1 }], deliveryType: 1, pickupDate: '2026-12-10' };

describe('AdminOpsService.previewCashOrder（收银台试算）', () => {
  it('没指定顾客 → 用店主的 userId 试算，且 skipMemberBenefits=true（散客不吃会员权益）', async () => {
    const { svc, order } = makeCashierSvc();
    await svc.previewCashOrder(9, { ...CASH_DTO });
    expect(order.preview).toHaveBeenCalledWith(50, { ...CASH_DTO, shopId: 1 }, { skipMemberBenefits: true, skipShopCheck: true });
  });

  it('指定顾客 → 用该顾客的 userId 试算，仍享受其会员权益（skipMemberBenefits=false）', async () => {
    const { svc, order } = makeCashierSvc({ user: { id: 7, deletedAt: null, role: 1 } });
    await svc.previewCashOrder(9, { ...CASH_DTO, customerId: 7 });
    expect(order.preview).toHaveBeenCalledWith(7, { ...CASH_DTO, customerId: 7, shopId: 1 }, { skipMemberBenefits: false, skipShopCheck: true });
  });

  it('顾客已注销 → 报原错误文案，不进试算', async () => {
    const { svc, order } = makeCashierSvc({ user: { id: 7, deletedAt: new Date(), role: 1 } });
    await expect(svc.previewCashOrder(9, { ...CASH_DTO, customerId: 7 }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR, message: '该顾客不存在或已注销' });
    expect(order.preview).not.toHaveBeenCalled();
  });

  it('店铺不存在 → 报原错误文案', async () => {
    const { svc, order } = makeCashierSvc({ shop: null });
    await expect(svc.previewCashOrder(9, { ...CASH_DTO }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR, message: '店铺不存在' });
    expect(order.preview).not.toHaveBeenCalled();
  });
});

describe('AdminOpsService.createCashOrder（现金单会员权益口径）', () => {
  it('散客单 → create 带 skipMemberBenefits=true，customerId 不传', async () => {
    const { svc, order } = makeCashierSvc();
    await svc.createCashOrder(9, { ...CASH_DTO, holdUnpaid: 1 });
    expect(order.create).toHaveBeenCalledWith(50, { ...CASH_DTO, holdUnpaid: 1, shopId: 1 }, {
      paidByAdmin: true,
      customerId: undefined,
      holdUnpaid: true,
      skipMemberBenefits: true,
      skipShopCheck: true,
    });
  });

  it('指定顾客 → 挂顾客名下且 skipMemberBenefits=false（照旧享受会员权益）', async () => {
    const { svc, order } = makeCashierSvc({ user: { id: 7, deletedAt: null, role: 1 } });
    await svc.createCashOrder(9, { ...CASH_DTO, customerId: 7 });
    expect(order.create).toHaveBeenCalledWith(7, { ...CASH_DTO, customerId: 7, shopId: 1 }, {
      paidByAdmin: true,
      customerId: 7,
      holdUnpaid: false,
      skipMemberBenefits: false,
      skipShopCheck: true,
    });
  });
});

/**
 * 订单检索：现场找单的三种输入——订单号、取餐码、顾客昵称/手机尾号。
 * 验收口径（与前端搜索框提示一致）：
 *  - 数字串同时匹配订单号/取餐码与手机尾号；
 *  - 非数字串只按昵称；
 *  - 不传关键词时不加 OR（保持原列表行为）。
 */
function makeOrdersSvc() {
  const prisma: any = {
    order: {
      findMany: jest.fn(async (): Promise<any[]> => []),
      count: jest.fn(async () => 0),
    },
    user: {
      findMany: jest.fn(async (): Promise<any[]> => []),
    },
  };
  const svc = new AdminOpsService(prisma, {} as any, {} as any, {} as any);
  return { svc, prisma };
}

describe('AdminOpsService.listOrders（订单搜索）', () => {
  it('数字关键词 → 订单号/取餐码前缀 + 手机尾号后 4 位对应的用户', async () => {
    const { svc, prisma } = makeOrdersSvc();
    prisma.user.findMany.mockResolvedValue([{ id: 9 }]);
    await svc.listOrders('2', '1234', 1, 20);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { phoneTail: '1234' },
      select: { id: true },
      take: 500,
    });
    const where = prisma.order.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: [2] });
    expect(where.OR).toEqual([
      { orderNo: { startsWith: '1234' } },
      { pickupCode: { startsWith: '1234' } },
      { userId: { in: [9] } },
    ]);
  });

  it('11 位手机号 → 取后 4 位查尾号', async () => {
    const { svc, prisma } = makeOrdersSvc();
    prisma.user.findMany.mockResolvedValue([{ id: 3 }]);
    await svc.listOrders(undefined, '13800138000', 1, 20);
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { phoneTail: '8000' } }));
    const where = prisma.order.findMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([
      { orderNo: { startsWith: '13800138000' } },
      { pickupCode: { startsWith: '13800138000' } },
      { userId: { in: [3] } },
    ]);
  });

  it('昵称关键词 → 先按昵称找人，再按 userId 查订单', async () => {
    const { svc, prisma } = makeOrdersSvc();
    prisma.user.findMany.mockResolvedValue([{ id: 3 }]);
    await svc.listOrders('2', '小明', 1, 20);
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { nickname: { contains: '小明' } } }));
    const where = prisma.order.findMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([
      { orderNo: { startsWith: '小明' } },
      { pickupCode: { startsWith: '小明' } },
      { userId: { in: [3] } },
    ]);
  });

  it('空关键词 → 不加 OR、不查 users，行为与改造前一致', async () => {
    const { svc, prisma } = makeOrdersSvc();
    await svc.listOrders('all', '  ', 1, 20);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
    const where = prisma.order.findMany.mock.calls[0][0].where;
    expect(where.OR).toBeUndefined();
  });
});
