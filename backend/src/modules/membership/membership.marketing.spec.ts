import { MembershipService } from './membership.service';
import { isLinkablePath } from '../marketing/marketing.service';

/**
 * 营销钩子（新人首单抽奖 / 邀请双向奖励 / 非会员持票可抽）的口径锁定。
 * 用内存假 prisma 跑 MembershipService 的真实分支。
 */
function makeFixture(opts: {
  memberLevel?: number;
  invitedBy?: number | null;
  newcomerTicketGranted?: number;
  paidBefore?: number;
  lotteryEnabled?: number;
  mode?: number;
  inviteeBonusCups?: number;
}) {
  const user: any = {
    id: 7,
    memberLevel: opts.memberLevel ?? 0,
    invitedBy: opts.invitedBy ?? null,
    newcomerTicketGranted: opts.newcomerTicketGranted ?? 0,
    status: 1,
  };
  const order: any = { id: 100, userId: 7, status: 2, memberSettled: 0, lotteryGranted: 0, paidAmount: 2500, finalAmount: 2500, groupId: null, payTime: new Date() };
  const tickets: any[] = [];
  const cups: any[] = [];
  const orderCountCalls: any[] = [];
  const db: any = {
    user: {
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.id === 7) return user;
        if (where.id === 3) return { id: 3, memberLevel: 1, status: 1 };
        return null;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (where.id !== 7) return { count: 0 };
        if (where.newcomerTicketGranted !== undefined && user.newcomerTicketGranted !== where.newcomerTicketGranted) return { count: 0 };
        if (where.memberLevel !== undefined && user.memberLevel !== where.memberLevel) return { count: 0 };
        Object.assign(user, data);
        return { count: 1 };
      }),
    },
    order: {
      findUnique: jest.fn(async () => order),
      count: jest.fn(async (args: any) => {
        orderCountCalls.push(args);
        return opts.paidBefore ?? 0;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (where.lotteryGranted !== undefined && order.lotteryGranted !== where.lotteryGranted) return { count: 0 };
        Object.assign(order, data);
        return { count: 1 };
      }),
    },
    lotteryConfig: {
      findFirst: jest.fn(async () => ({ id: 1, enabled: opts.lotteryEnabled ?? 1, marginRateBp: 6000, extractRateBp: 800 })),
    },
    marketingConfig: {
      findUnique: jest.fn(async () => ({ id: 1, newcomerLotteryMode: opts.mode ?? 2, inviteeBonusCups: opts.inviteeBonusCups ?? 1 })),
    },
    memberConfig: { findUnique: jest.fn(async () => ({ memberThresholdCents: 10000, orderOffCents: 200, freeCupCapCents: 3000 })) },
    lotteryTicket: {
      findUnique: jest.fn(async (): Promise<any> => null),
      create: jest.fn(async ({ data }: any) => { tickets.push(data); return data; }),
      count: jest.fn(async () => tickets.length),
    },
    lotteryBudget: { upsert: jest.fn(async () => ({})) },
    freeCup: {
      create: jest.fn(async ({ data }: any) => {
        if (cups.some((c) => c.eventKey === data.eventKey)) {
          const e: any = new Error('dup');
          e.code = 'P2002';
          throw e;
        }
        cups.push(data);
        return data;
      }),
    },
  };
  db.$transaction = jest.fn(async (fn: any) => fn(db));
  const svc = new MembershipService(db);
  return { svc, db, user, order, tickets, cups, orderCountCalls };
}

describe('新人首单抽奖', () => {
  it('所有新人模式：非会员首笔实付单发 1 张票，并占用一人一次的标记', async () => {
    const f = makeFixture({ mode: 2 });
    await f.svc.onOrderPaid(100);
    expect(f.tickets).toHaveLength(1);
    expect(f.tickets[0]).toMatchObject({ userId: 7, orderId: 100 });
    expect(f.user.newcomerTicketGranted).toBe(1);
  });

  it('已领过 / 此前有实付单 / 活动关闭 / 模式关闭：都不发', async () => {
    for (const o of [{ newcomerTicketGranted: 1 }, { paidBefore: 1 }, { lotteryEnabled: 0 }, { mode: 0 }]) {
      const f = makeFixture(o);
      await f.svc.onOrderPaid(100);
      expect(f.tickets).toHaveLength(0);
    }
  });

  it('仅好友邀请模式：自然新人不发，被邀请的新人发', async () => {
    const a = makeFixture({ mode: 1, invitedBy: null });
    await a.svc.onOrderPaid(100);
    expect(a.tickets).toHaveLength(0);
    const b = makeFixture({ mode: 1, invitedBy: 3 });
    await b.svc.onOrderPaid(100);
    expect(b.tickets).toHaveLength(1);
  });

  it('组合单：判断「此前有没有付过款」时排除本单与同组子单', async () => {
    const f = makeFixture({});
    f.order.groupId = 9;
    await f.svc.onOrderPaid(100);
    const where = f.orderCountCalls[0].where;
    expect(where.id).toEqual({ not: 100 });
    expect(where.OR).toEqual([{ groupId: null }, { groupId: { not: 9 } }]);
  });

  it('会员照旧每单发票，不占新人标记', async () => {
    const f = makeFixture({ memberLevel: 1, newcomerTicketGranted: 0 });
    await f.svc.onOrderPaid(100);
    expect(f.tickets).toHaveLength(1);
    expect(f.user.newcomerTicketGranted).toBe(0);
  });
});

describe('邀请双向奖励', () => {
  it('被邀请人入会：自己首杯 + 额外 N 杯，邀请人（会员）得 1 杯；重复回调不多发', async () => {
    const f = makeFixture({ invitedBy: 3, inviteeBonusCups: 1 });
    const r = await f.svc.unlockMembership(f.db, 7, 10000);
    expect(r).toEqual({ becameMember: true, invitedBy: 3 });
    expect(f.cups.map((c) => [c.userId, c.source])).toEqual([
      [7, 'first_cup'],
      [3, 'referral'],
      [7, 'invitee_bonus'],
    ]);
    const again = await f.svc.unlockMembership(f.db, 7, 10000);
    expect(again.becameMember).toBe(false);
    expect(f.cups).toHaveLength(3);
  });

  it('额外杯数配 0：退回单边奖励', async () => {
    const f = makeFixture({ invitedBy: 3, inviteeBonusCups: 0 });
    await f.svc.unlockMembership(f.db, 7, 10000);
    expect(f.cups.filter((c) => c.source === 'invitee_bonus')).toHaveLength(0);
  });

  it('不是被邀请来的：没有额外杯', async () => {
    const f = makeFixture({ invitedBy: null });
    await f.svc.unlockMembership(f.db, 7, 10000);
    expect(f.cups.map((c) => c.source)).toEqual(['first_cup']);
  });
});

describe('非会员抽奖', () => {
  it('没有票时按身份给出引导文案', async () => {
    const f = makeFixture({});
    await expect(f.svc.drawLottery(7)).rejects.toThrow('充值成为会员后，每单都能抽奖');
    const m = makeFixture({ memberLevel: 1 });
    await expect(m.svc.drawLottery(7)).rejects.toThrow('抽奖机会用完啦');
  });
});

describe('活动位跳转白名单', () => {
  it('只允许小程序内已知页面，可带参数；外链/未知页拒绝', () => {
    expect(isLinkablePath('')).toBe(true);
    expect(isLinkablePath('/pages/menu/menu?mode=pickup')).toBe(true);
    expect(isLinkablePath('/pages/lottery/lottery')).toBe(true);
    expect(isLinkablePath('https://evil.example.com')).toBe(false);
    expect(isLinkablePath('/pages/admin/secret')).toBe(false);
  });
});
