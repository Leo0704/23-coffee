import { MembershipAdminService } from './membership.admin.service';

function makeSvc() {
  const created: any[] = [];
  const prisma: any = {
    lotteryPrize: {
      create: jest.fn(async ({ data }: any) => { created.push(data); return { id: 1, ...data }; }),
      findMany: jest.fn(async (): Promise<any[]> => []),
    },
    lotteryConfig: {
      findFirst: jest.fn(async () => ({ id: 1, enabled: 1 })),
      update: jest.fn(async () => ({ ok: true })),
    },
  };
  return { created, prisma, svc: new MembershipAdminService(prisma, {} as any, {} as any) };
}

describe('洗牌盲盒后台入参', () => {
  it('实物礼品保存 boxCount/giftDesc，旧 weight/stock 不再写入', async () => {
    const { created, svc } = makeSvc();
    await svc.createLotteryPrize({
      name: '神秘小礼品', type: 4, boxCount: 1, giftDesc: '到店出示给咖啡师领取',
      weight: 100, stock: 0,
    });
    expect(created[0]).toMatchObject({ type: 4, boxCount: 1, giftDesc: '到店出示给咖啡师领取' });
    expect(created[0]).not.toHaveProperty('weight');
    expect(created[0]).not.toHaveProperty('stock');
  });

  it.each([
    [{ name: '谢谢参与', type: 3, boxCount: 1 }, '奖品类型不合法'],
    [{ name: '红包', type: 0, amountCents: 100, boxCount: 0 }, '每箱张数'],
    [{ name: '红包', type: 0, amountCents: 100, boxCount: 1.5 }, '每箱张数'],
    [{ name: '随机', type: 2, minCents: 500, maxCents: 100, boxCount: 1 }, '随机红包'],
    [{ name: '免单', type: 1, capCents: 0, boxCount: 1 }, '免单封顶'],
    [{ name: '免单', type: 1, boxCount: 1 }, '免单封顶'],
    [{ name: '', type: 4, boxCount: 1 }, '奖品名称'],
  ])('无效输入会被拒绝：%p', async (dto: any, message: string) => {
    const { created, svc } = makeSvc();
    await expect(svc.createLotteryPrize(dto)).rejects.toThrow(message);
    expect(created).toHaveLength(0);
  });

  it('按当前配置每箱总张数超过 1000：保存前就拒绝', async () => {
    const { prisma, svc } = makeSvc();
    prisma.lotteryPrize.findMany.mockResolvedValue([
      { boxCount: 200 }, { boxCount: 200 }, { boxCount: 200 }, { boxCount: 200 }, { boxCount: 200 },
    ]);
    await expect(svc.createLotteryPrize({ name: '红包', type: 0, amountCents: 100, boxCount: 200 }))
      .rejects.toThrow('每箱总张数');
  });

  it('活动开关拒绝 0/1 以外的值', async () => {
    const { prisma, svc } = makeSvc();
    await expect(svc.updateLotteryConfig({ enabled: 2 })).rejects.toThrow('活动开关');
    expect(prisma.lotteryConfig.update).not.toHaveBeenCalled();
  });
});
