/**
 * user 模块单测：账号合并 mergeAccounts（回归一次线上 500）。
 * 事故链：migrate 列表里残留已删模型 userCoupon/pointLog/grantLog → tx.xxx 是 undefined
 * → undefined.updateMany 抛 TypeError → 整个合并事务回滚 → 后台建档会员用微信绑同号时 500。
 * 假 prisma 的 delegate 面直接从 Prisma.dmmf（真实 schema）生成：代码再引用不存在的模型会当场 TypeError。
 */
import { ErrorCode } from '../../common/enums/error-code.enum';
import { Prisma } from '@prisma/client';
import { hashPhone } from '../../common/utils/crypto';
import { UserService } from './user.service';

const wx = require('../../common/utils/wx');

const PHONE = '13800000000';

/** 真实 schema 的 delegate 名（lowerCamel 模型名） */
const REAL_DELEGATES = new Set(
  Prisma.dmmf.datamodel.models.map((m) => m.name.charAt(0).toLowerCase() + m.name.slice(1)),
);

/** 期望被迁移的表（10 张关联表 + user 自身的 invitedBy 改挂） */
const EXPECTED_TABLES = [
  'address',
  'balanceLog',
  'freeCup',
  'lotteryBoxSlot',
  'lotteryDrawLog',
  'lotteryTicket',
  'notification',
  'order',
  'orderGroup',
  'paymentTransaction',
  'rechargeOrder',
];

/**
 * 极简假 prisma：只实现 user.service 合并链路用到的面。
 * delegate 只按真实 schema 生成 —— 引用已删模型会读到 undefined，直接暴露事故原因。
 */
function makeFakePrisma(users: Map<number, any>) {
  const migrated: Record<string, any[]> = {}; // 表名 → updateMany 入参
  const txLike: any = {};
  for (const d of REAL_DELEGATES) {
    if (d === 'user') continue;
    txLike[d] = {
      updateMany: jest.fn(async (args: any) => {
        (migrated[d] ??= []).push(args);
        return { count: 0 };
      }),
    };
  }
  txLike.user = {
    findUnique: jest.fn(async ({ where: { id } }: any) => users.get(id) ?? null),
    update: jest.fn(async ({ where: { id }, data }: any) => {
      const u = users.get(id);
      Object.assign(u, data);
      return u;
    }),
    // 照抄 where: { invitedBy, id: { not } } 的语义
    updateMany: jest.fn(async ({ where, data }: any) => {
      let count = 0;
      for (const u of users.values()) {
        if (u.invitedBy !== where.invitedBy) continue;
        if (where.id?.not != null && u.id === where.id.not) continue;
        u.invitedBy = data.invitedBy;
        count++;
      }
      return { count };
    }),
  };
  const prisma: any = {
    ...txLike,
    user: {
      ...txLike.user,
      findFirst: jest.fn(async ({ where }: any) => {
        for (const u of users.values()) {
          if (where.id?.not != null && u.id === where.id.not) continue;
          if (u.phoneHash === where.phoneHash && u.deletedAt === where.deletedAt) return u;
        }
        return null;
      }),
    },
    $transaction: jest.fn(async (fn: any) => fn(txLike)),
  };
  const redis: any = { del: jest.fn().mockResolvedValue(1) };
  return { svc: new UserService(prisma, redis), prisma, redis, txLike, migrated };
}

/** keep = 当前登录的新微信号；from = 后台/历史建档的老号（带手机号） */
function seed(keep: any, from: any, others: any[] = []) {
  const base: Record<string, any> = { role: 1, status: 1, memberLevel: 0, balance: 0, deletedAt: null, invitedBy: null, unionid: null, nickname: null, avatar: null, phoneHash: null, phoneEncrypted: null, invitationCode: 'INV' };
  const users = new Map<number, any>();
  users.set(keep.id, { ...base, ...keep });
  users.set(from.id, { ...base, ...from, phoneHash: from.phoneHash ?? hashPhone(PHONE), deletedAt: null });
  for (const o of others) users.set(o.id, { ...base, ...o });
  return users;
}

describe('UserService（账号合并 mergeAccounts）', () => {
  beforeEach(() => {
    jest.spyOn(wx, 'getPhoneNumberByCode').mockResolvedValue(PHONE);
  });
  afterEach(() => jest.restoreAllMocks());

  it('回归：migrate 列表不含已删模型（引用即 undefined.updateMany → 事务回滚 → 500）', () => {
    for (const gone of ['userCoupon', 'pointLog', 'grantLog']) {
      expect(REAL_DELEGATES.has(gone)).toBe(false); // schema 里已无这些 model
    }
    for (const t of EXPECTED_TABLES) expect(REAL_DELEGATES.has(t)).toBe(true);
  });

  it('绑同号触发合并：10 张关联表全部改挂 keep，旧号软删停用', async () => {
    const users = seed({ id: 2 }, { id: 7, balance: 500 });
    const { svc, redis, migrated } = makeFakePrisma(users);
    const r = await svc.savePhone(2, { code: 'c' });
    expect(r).toEqual({ ok: true, merged: true });
    // 一张不落：少迁一张就是资产丢失，多写一个已删模型就是 TypeError
    expect(Object.keys(migrated).sort()).toEqual(EXPECTED_TABLES);
    for (const t of EXPECTED_TABLES) {
      expect(migrated[t]).toHaveLength(1);
      expect(migrated[t][0]).toEqual({ where: { userId: 7 }, data: { userId: 2 } });
    }
    const keep = users.get(2)!;
    const from = users.get(7)!;
    expect(keep.balance).toBe(500); // 余额累加
    expect(keep.phoneHash).toBeTruthy(); // 手机号落到保留号
    expect(from.status).toBe(0);
    expect(from.mergedIntoId).toBe(2);
    expect(from.deletedAt).toBeInstanceOf(Date);
    expect(from.unionid).toBeNull();
    expect(from.balance).toBe(0);
    expect(redis.del).toHaveBeenCalledWith('session:7'); // 旧号登录会话必须作废，否则旧 token 能以已注销身份继续调接口
    expect(from.invitationCode.startsWith('old7_')).toBe(true);
  });

  it('会员资格不丢：旧号是会员、新号不是 → 合并后升为会员', async () => {
    const users = seed({ id: 2, memberLevel: 0 }, { id: 7, memberLevel: 1 });
    const { svc } = makeFakePrisma(users);
    await svc.savePhone(2, { code: 'c' });
    expect(users.get(2)!.memberLevel).toBe(1);
  });

  it('会员资格只升不降：新号已是会员、旧号不是 → 保持 1', async () => {
    const users = seed({ id: 2, memberLevel: 1 }, { id: 7, memberLevel: 0 });
    const { svc } = makeFakePrisma(users);
    await svc.savePhone(2, { code: 'c' });
    expect(users.get(2)!.memberLevel).toBe(1);
  });

  it('老带新：别人挂在旧号名下的 invitedBy 改挂 keep，且不把自己挂到自己身上', async () => {
    // 3/4 号是被旧号(7)邀请的；keep(2) 自己当初也是用旧号的邀请码注册的
    const users = seed({ id: 2, invitedBy: 7 }, { id: 7 }, [
      { id: 3, invitedBy: 7 },
      { id: 4, invitedBy: 7 },
      { id: 5, invitedBy: 2 },
    ]);
    const { svc, txLike } = makeFakePrisma(users);
    await svc.savePhone(2, { code: 'c' });
    expect(users.get(3)!.invitedBy).toBe(2);
    expect(users.get(4)!.invitedBy).toBe(2);
    expect(users.get(5)!.invitedBy).toBe(2); // 原本挂 keep 的不动
    expect(users.get(2)!.invitedBy).not.toBe(2); // 排除 keepId，避免自己邀请自己
    expect(txLike.user.updateMany).toHaveBeenCalledWith({
      where: { invitedBy: 7, id: { not: 2 } },
      data: { invitedBy: 2 },
    });
  });

  it('管理员号不可被合并（role=2 保护）', async () => {
    const users = seed({ id: 2 }, { id: 7, role: 2 });
    const { svc, prisma } = makeFakePrisma(users);
    await expect(svc.savePhone(2, { code: 'c' })).rejects.toMatchObject({ code: ErrorCode.PERMISSION_DENIED });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(users.get(7)!.status).toBe(1); // 没被软删
  });
});
