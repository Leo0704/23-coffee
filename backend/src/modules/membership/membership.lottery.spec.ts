import { MembershipAdminService } from './membership.admin.service';
import {
  buildLotteryBoxSlots,
  lotteryBoxTotal,
  snapshotLotteryPrize,
} from './membership.lottery';

const recommendedPrizes = () => [
  { id: 1, name: '随机小红包', type: 2, minCents: 88, maxCents: 288, boxCount: 13 },
  { id: 2, name: '手气不错', type: 2, minCents: 300, maxCents: 500, boxCount: 5 },
  { id: 3, name: '神秘小礼品', type: 4, giftDesc: '到店领取', boxCount: 1 },
  { id: 4, name: '本单免单', type: 1, capCents: 3000, boxCount: 1 },
];

describe('洗牌盲盒装签', () => {
  it('推荐配比：13 + 5 + 1 + 1 = 20，免单与礼品每箱各恰好 1 张', () => {
    const slots = buildLotteryBoxSlots(recommendedPrizes(), () => 0.42);
    expect(slots).toHaveLength(20);
    expect(lotteryBoxTotal(recommendedPrizes())).toBe(20);
    expect(slots.filter((s) => s.prizeId === 1)).toHaveLength(13);
    expect(slots.filter((s) => s.prizeId === 2)).toHaveLength(5);
    expect(slots.filter((s) => s.prizeType === 4)).toHaveLength(1);
    expect(slots.filter((s) => s.prizeType === 1)).toHaveLength(1);
    expect(slots.map((s) => s.slotNo)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it('快照不受后续改名、改金额影响；旧谢谢参与不会装箱', () => {
    const prize: any = { id: 9, name: '原礼品', type: 4, giftDesc: '原说明', boxCount: 1 };
    const snapshot = snapshotLotteryPrize(prize);
    prize.name = '新礼品';
    prize.giftDesc = '新说明';
    expect(snapshot.name).toBe('原礼品');
    expect(snapshot.giftDesc).toBe('原说明');

    const slots = buildLotteryBoxSlots([
      prize,
      { id: 10, name: '谢谢参与', type: 3, boxCount: 99 },
      { id: 11, name: '停用配比', type: 0, amountCents: 100, boxCount: 0 },
    ]);
    expect(slots).toHaveLength(1);
    expect(slots[0].prizeSnapshot.name).toBe('新礼品');
  });
});

describe('实物礼品原子核销（店员后台）', () => {
  function makeClaimFixture() {
    const row: any = { id: 33, userId: 7, prizeType: 4, giftStatus: 1, claimedAt: null };
    const prisma: any = {
      lotteryDrawLog: {
        updateMany: jest.fn(async ({ where, data }: any) => {
          const match = row.id === where.id && row.prizeType === where.prizeType
            && row.giftStatus === where.giftStatus;
          if (!match) return { count: 0 };
          row.giftStatus = data.giftStatus;
          row.claimedAt = data.claimedAt;
          return { count: 1 };
        }),
        findFirst: jest.fn(async ({ where }: any) => (
          row.id === where.id && row.prizeType === where.prizeType
            ? { giftStatus: row.giftStatus }
            : null
        )),
      },
    };
    return { row, svc: new MembershipAdminService(prisma, {} as any, {} as any) };
  }

  it('待领取可核销，重复核销失败；礼品记录不存在也失败', async () => {
    const { svc } = makeClaimFixture();
    await expect(svc.claimLotteryGift(33, 1)).resolves.toMatchObject({ ok: true, giftStatus: 2 });
    await expect(svc.claimLotteryGift(33, 1)).rejects.toThrow('已经核销');
    await expect(svc.claimLotteryGift(0, 1)).rejects.toThrow('不存在');
  });

  it('两个并发请求只有一个能核销成功', async () => {
    const { row, svc } = makeClaimFixture();
    const results = await Promise.allSettled([svc.claimLotteryGift(33, 1), svc.claimLotteryGift(33, 1)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(row.giftStatus).toBe(2);
  });
});
