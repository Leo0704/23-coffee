/**
 * auth 模块单测（综合评估报告阶段二-11：真实发 token 链路此前 0 测试）。
 * 覆盖：devLogin 双闸、logout 分会话键、wxLogin 的软删合并回主号分支（外部依赖全 mock）。
 */
import { AuthService } from './auth.service';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { verifyToken } from '../../common/utils/jwt';

function makeDeps() {
  const store = new Map<string, string>();
  const redis: any = {
    set: jest.fn(async (k: string, v: string): Promise<void> => void store.set(k, v)),
    get: jest.fn(async (k: string): Promise<string | null> => store.get(k) ?? null),
    del: jest.fn(async (k: string): Promise<void> => void store.delete(k)),
  };
  const prisma: any = {
    user: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(async ({ where, data }: any) => ({ id: where.id, openid: 'oX', role: 1, ...data })),
    },
  };
  const membership: any = { onRegister: jest.fn(async () => {}) };
  return { svc: new AuthService(prisma, redis, membership), prisma, redis, membership, store };
}

const USER = {
  id: 7, openid: 'oABC', unionid: null as string | null, role: 1, status: 1, deletedAt: null as Date | null,
  nickname: 'n', avatar: '', phoneEncrypted: null as string | null, invitationCode: 'INV001', mergedIntoId: null as number | null,
};

describe('AuthService（登录发 token 链路）', () => {
  // ---------- devLogin 双闸 ----------
  describe('devLogin（生产后门双闸）', () => {
    it('NODE_ENV=production：即使 ENABLE_DEV_LOGIN=1 也拒绝（代码级硬闸）', async () => {
      const { svc } = makeDeps();
      process.env.NODE_ENV = 'production';
      process.env.ENABLE_DEV_LOGIN = '1';
      await expect(svc.devLogin()).rejects.toThrow(BizError);
      process.env.NODE_ENV = 'test';
    });
    it('非生产但开关未开 → 拒绝', async () => {
      const { svc } = makeDeps();
      process.env.NODE_ENV = 'test';
      delete process.env.ENABLE_DEV_LOGIN;
      await expect(svc.devLogin()).rejects.toMatchObject({ code: ErrorCode.PERMISSION_DENIED });
    });
    it('开关打开：发 token 并写会话，token 可被 verifyToken 验过', async () => {
      const { svc, prisma, store } = makeDeps();
      process.env.ENABLE_DEV_LOGIN = '1';
      (prisma.user.findFirst as jest.Mock).mockResolvedValue(null);
      (prisma.user.create as jest.Mock).mockImplementation(async ({ data }: any) => ({ id: 99, openid: data.openid, role: 1, phoneEncrypted: data.phoneEncrypted }));
      const r = await svc.devLogin();
      expect(r.token).toBeTruthy();
      expect(verifyToken(r.token)).toMatchObject({ uid: 99, role: 1 });
      expect(store.get('session:99')).toBe(r.token); // 会话可吊销的前提：token 确实进了 Redis
      delete process.env.ENABLE_DEV_LOGIN;
    });
  });

  // ---------- wxLogin 主链路 ----------
  describe('wxLogin', () => {
    const wx = require('../../common/utils/wx');
    beforeEach(() => {
      jest.spyOn(wx, 'code2Session').mockResolvedValue({ openid: 'oABC', session_key: 'k' });
    });
    it('老用户登录：发 token + 写 session:{uid}，30 天 TTL', async () => {
      const { svc, prisma, redis } = makeDeps();
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({ ...USER });
      const r = await svc.wxLogin('code');
      expect(verifyToken(r.token)).toMatchObject({ uid: 7, openid: 'oABC' });
      expect(redis.set).toHaveBeenCalledWith('session:7', r.token, 60 * 60 * 24 * 30);
      expect(r.isNewUser).toBe(false);
      expect(r.userInfo.needPhone).toBe(true); // 未绑手机号 → 前端据此引导（22004 事故的另一半）
    });
    it('新用户：建号 + 发 token', async () => {
      const { svc, prisma } = makeDeps();
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
      (prisma.user.create as jest.Mock).mockResolvedValue({ ...USER, id: 8, nickname: null });
      const r = await svc.wxLogin('code');
      expect(r.isNewUser).toBe(true);
      expect(verifyToken(r.token).uid).toBe(8);
    });
    it('软删号已并入主号：登回主号而非重建分身', async () => {
      const { svc, prisma } = makeDeps();
      (prisma.user.findUnique as jest.Mock)
        .mockResolvedValueOnce({ ...USER, deletedAt: new Date(), mergedIntoId: 5 }) // 旧号
        .mockResolvedValueOnce({ ...USER, id: 5 }); // 主号
      (prisma.user.update as jest.Mock).mockResolvedValue({ ...USER, id: 5 });
      const r = await svc.wxLogin('code');
      expect(r.userInfo.userId).toBe(5);
      expect(verifyToken(r.token).uid).toBe(5);
      expect(prisma.user.create).not.toHaveBeenCalled(); // 绝不重建
    });
  });

  // ---------- logout ----------
  it('logout 默认删小程序会话；scope=admin 只删后台会话（不互相顶号）', async () => {
    const { svc, store } = makeDeps();
    store.set('session:7', 't1');
    store.set('session:admin:7', 't2');
    await svc.logout(7);
    expect(store.has('session:7')).toBe(false);
    expect(store.has('session:admin:7')).toBe(true);
    await svc.logout(7, 'admin');
    expect(store.has('session:admin:7')).toBe(false);
  });
});
