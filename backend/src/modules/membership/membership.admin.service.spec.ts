/**
 * 充值档位单测：saveRechargeTier 只能写 RechargeTier 现存的列。
 * 存在理由：couponId / giftCount 两列已被 migration 删除，但写库的 data 是 any，
 * tsc 拦不住 —— 一旦回归，后台「新增/编辑充值档」会直接 500（Prisma Unknown argument）。
 * 假 prisma 只实现 rechargeTier 这一张表，不开真库（照 stock.service.spec.ts 的直接 new 模式）。
 */
import { MembershipAdminService } from './membership.admin.service';

function makeFakePrisma(rows: any[] = []) {
  const calls: any[] = [];
  const rechargeTier = {
    create: jest.fn(async ({ data }: any) => {
      calls.push(data);
      return { id: 99, ...data };
    }),
    update: jest.fn(async ({ where, data }: any) => {
      calls.push(data);
      return { id: where.id, ...data };
    }),
    findUnique: jest.fn(async ({ where: { id } }: any) => rows.find((r) => r.id === id) ?? null),
  };
  return { prisma: { rechargeTier } as any, calls };
}

function makeSvc(rows: any[] = []) {
  const { prisma, calls } = makeFakePrisma(rows);
  return { svc: new MembershipAdminService(prisma, {} as any, {} as any), calls };
}

function makeRechargeFixture(opts: { user?: any; unlock?: any } = {}) {
  const user = opts.user === undefined ? { id: 7, deletedAt: null } : opts.user;
  const calls = {
    txCount: 0,
    txClients: [] as any[],
    userUpdate: [] as any[],
    balanceLog: [] as any[],
    rechargeOrder: [] as any[],
    unlock: [] as any[],
    order: [] as string[],
  };
  const prisma: any = {
    user: {
      findUnique: jest.fn(async ({ where }: any) => (user && user.id === where.id ? user : null)),
    },
    $transaction: jest.fn(async (fn: any) => {
      calls.txCount += 1;
      calls.order.push('$transaction');
      const tx: any = {
        user: {
          update: jest.fn(async (args: any) => {
            calls.order.push('user.update');
            calls.userUpdate.push(args);
            return { id: args.where.id };
          }),
        },
        balanceLog: {
          create: jest.fn(async (args: any) => {
            calls.order.push('balanceLog.create');
            calls.balanceLog.push(args.data);
            return { id: 1, ...args.data };
          }),
        },
        rechargeOrder: {
          create: jest.fn(async (args: any) => {
            calls.order.push('rechargeOrder.create');
            calls.rechargeOrder.push(args.data);
            return { id: 1, ...args.data };
          }),
        },
      };
      calls.txClients.push(tx);
      return fn(tx);
    }),
  };
  const member = {
    unlockMembership: jest.fn(async (tx: any, uid: number, cents: number) => {
      calls.order.push('unlockMembership');
      calls.unlock.push({ tx, uid, cents });
      return opts.unlock ?? { becameMember: true, invitedBy: null };
    }),
  };
  return { prisma, member, calls };
}

describe('MembershipAdminService.rechargeBalance（后台线下充值 = 会员充值）', () => {
  it('充 100 元：余额 +10000、写流水 + 充值单、调 unlockMembership，返回 becameMember=true', async () => {
    const { prisma, member, calls } = makeRechargeFixture();
    const svc = new MembershipAdminService(prisma, {} as any, member as any);

    const r = await svc.rechargeBalance(3, 7, 10000, '线下收现金');

    expect(r).toEqual({ ok: true, becameMember: true, invitedBy: null });
    expect(calls.userUpdate).toEqual([{ where: { id: 7 }, data: { balance: { increment: 10000 } } }]);
    expect(calls.balanceLog).toHaveLength(1);
    expect(calls.balanceLog[0]).toMatchObject({ userId: 7, amount: 10000, type: 1, operatorId: 3, remark: '线下收现金' });
    expect(calls.rechargeOrder).toHaveLength(1);
    const rc = calls.rechargeOrder[0];
    expect(rc).toMatchObject({ userId: 7, amount: 10000, status: 2, tierId: null });
    expect(rc.rechargeNo).toMatch(/^R\d{14}\d{6}$/);
    expect(rc.payTime).toBeInstanceOf(Date);
    // 会员升级必须复用同一个事务客户端，否则升会员和加余额不在一个原子操作里
    expect(calls.unlock).toHaveLength(1);
    expect(calls.unlock[0].uid).toBe(7);
    expect(calls.unlock[0].cents).toBe(10000);
    expect(calls.unlock[0].tx).toBe(calls.txClients[0]);
    // 顺序：先记账（余额/流水/充值单），最后才解锁会员
    expect(calls.order).toEqual(['$transaction', 'user.update', 'balanceLog.create', 'rechargeOrder.create', 'unlockMembership']);
  });

  it('备注为空时流水写默认「后台充值」，并把 invitedBy 透传给前端', async () => {
    const { prisma, member, calls } = makeRechargeFixture({ unlock: { becameMember: true, invitedBy: 5 } });
    const svc = new MembershipAdminService(prisma, {} as any, member as any);

    const r = await svc.rechargeBalance(3, 7, 10000);

    expect(r).toEqual({ ok: true, becameMember: true, invitedBy: 5 });
    expect(calls.balanceLog[0].remark).toBe('后台充值');
  });

  it('未达门槛 / 已是会员（becameMember=false）：仍写 RechargeOrder，不阻断、不回滚', async () => {
    const { prisma, member, calls } = makeRechargeFixture({ unlock: { becameMember: false, invitedBy: null } });
    const svc = new MembershipAdminService(prisma, {} as any, member as any);

    const r = await svc.rechargeBalance(3, 7, 5000);

    expect(r).toEqual({ ok: true, becameMember: false, invitedBy: null });
    expect(calls.userUpdate).toHaveLength(1);
    expect(calls.balanceLog).toHaveLength(1);
    expect(calls.rechargeOrder).toHaveLength(1);
    expect(calls.rechargeOrder[0]).toMatchObject({ userId: 7, amount: 5000, status: 2, tierId: null });
    expect(calls.unlock).toHaveLength(1);
  });

  it('金额 <= 0 / 用户不存在 / 用户已删：不进事务、不调 unlockMembership', async () => {
    const bad = makeRechargeFixture();
    const badSvc = new MembershipAdminService(bad.prisma, {} as any, bad.member as any);
    await expect(badSvc.rechargeBalance(3, 7, 0)).rejects.toThrow('充值金额须大于 0');
    await expect(badSvc.rechargeBalance(3, 7, -100)).rejects.toThrow('充值金额须大于 0');
    expect(bad.prisma.$transaction).not.toHaveBeenCalled();
    expect(bad.member.unlockMembership).not.toHaveBeenCalled();

    const missing = makeRechargeFixture({ user: null });
    const missingSvc = new MembershipAdminService(missing.prisma, {} as any, missing.member as any);
    await expect(missingSvc.rechargeBalance(3, 7, 10000)).rejects.toThrow('用户不存在');

    const deleted = makeRechargeFixture({ user: { id: 7, deletedAt: new Date() } });
    const deletedSvc = new MembershipAdminService(deleted.prisma, {} as any, deleted.member as any);
    await expect(deletedSvc.rechargeBalance(3, 7, 10000)).rejects.toThrow('用户不存在');

    for (const f of [missing, deleted]) {
      expect(f.prisma.$transaction).not.toHaveBeenCalled();
      expect(f.calls.userUpdate).toHaveLength(0);
      expect(f.calls.balanceLog).toHaveLength(0);
      expect(f.calls.rechargeOrder).toHaveLength(0);
      expect(f.member.unlockMembership).not.toHaveBeenCalled();
    }
  });
});

describe('MembershipAdminService.saveRechargeTier（档位列白名单）', () => {
  it('新增：只下发 amount/sortOrder/isActive，不带已删除的 couponId、giftCount', async () => {
    const { svc, calls } = makeSvc();
    const r = await svc.saveRechargeTier(1, { amount: 10000, couponId: 7, giftCount: 3, sortOrder: 2, isActive: 1 });
    expect(r).toEqual({ id: 99 });
    expect(Object.keys(calls[0]).sort()).toEqual(['amount', 'isActive', 'sortOrder']);
  });

  it('编辑：未传的 sortOrder / isActive 用旧值回填，且同样不带已删除列', async () => {
    const { svc, calls } = makeSvc([{ id: 5, amount: 10000, sortOrder: 4, isActive: 0 }]);
    const r = await svc.saveRechargeTier(1, { id: 5, amount: 20000, couponId: 7, giftCount: 3 });
    expect(r).toEqual({ ok: true });
    expect(calls[0]).toEqual({ amount: 20000, sortOrder: 4, isActive: 0 });
  });

  it('金额非整元 / 非正数被拒', async () => {
    const { svc } = makeSvc();
    await expect(svc.saveRechargeTier(1, { amount: 99.5 })).rejects.toThrow();
    await expect(svc.saveRechargeTier(1, { amount: 0 })).rejects.toThrow();
  });
});
