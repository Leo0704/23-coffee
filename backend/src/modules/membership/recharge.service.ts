import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { BizError, ErrorCode } from '../../common';
import { genRechargeNo } from '../../common/utils/id';
import { PaymentService } from '../payment/payment.service';

@Injectable()
export class RechargeService {
  constructor(
    private prisma: PrismaService,
    private payment: PaymentService,
    private redis: RedisService,
  ) {}

  // 启用的充值档位（小程序充值页展示）
  async listTiers() {
    const tiers = await this.prisma.rechargeTier.findMany({
      where: { isActive: 1 },
      orderBy: [{ sortOrder: 'asc' }, { amount: 'asc' }],
    });
    return tiers.map((t: any) => ({ id: t.id, amount: t.amount }));
  }

  // 创建充值单（须已绑手机号——钱要落到真实会员头上）
  async create(userId: number, tierId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BizError(ErrorCode.MEMBER_NOT_FOUND);
    if (!user.phoneEncrypted) throw new BizError(ErrorCode.PHONE_VERIFICATION_FAILED); // 未绑手机号不能充值
    const tier = await this.prisma.rechargeTier.findUnique({ where: { id: tierId } });
    if (!tier || tier.isActive !== 1) throw new BizError(ErrorCode.RECHARGE_TIER_NOT_FOUND);
    // 防重复发起：15 分钟内同档位未完成的单直接复用——用户「支付成功但回调未落地」后重试
    // 时不再新建一单二次扣款（原有单微信侧也只会付一次）。
    // 「先查再建」本身有竞态：双击/双设备并发时两个请求都查不到 pend、各自建一张都能付。
    // 用 Redis 锁把「查+建」串行化：抢不到锁的那个短轮询 pend，建好即复用同一张。
    const findPend = () => this.prisma.rechargeOrder.findFirst({
      where: { userId, status: 1, tierId: tier.id, createdAt: { gte: new Date(Date.now() - 15 * 60 * 1000) } },
      orderBy: { id: 'desc' },
    });
    const pend0 = await findPend();
    if (pend0) {
      return { rechargeId: pend0.id, rechargeNo: pend0.rechargeNo, amount: pend0.amount, reused: true };
    }
    const lockKey = `recharge:create:${userId}:${tier.id}`;
    const lockOwner = crypto.randomUUID();
    let lockState: 'ok' | 'busy' | 'err' = 'err';
    try {
      lockState = (await this.redis.raw.set(lockKey, lockOwner, 'EX', 10, 'NX')) ? 'ok' : 'busy';
    } catch {
      lockState = 'err'; // Redis 故障放行直建（退回旧行为，不阻断充值）
    }
    const release = async () => {
      if (lockState !== 'ok') return;
      try {
        await this.redis.raw.eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
          1,
          lockKey,
          lockOwner,
        );
      } catch { /* 锁等 TTL 过期兜底 */ }
    };
    try {
      const pend = await findPend();
      if (pend) {
        return { rechargeId: pend.id, rechargeNo: pend.rechargeNo, amount: pend.amount, reused: true };
      }
      if (lockState === 'busy') {
        for (let i = 0; i < 10; i++) {
          await new Promise((r) => setTimeout(r, 200));
          const p2 = await findPend();
          if (p2) return { rechargeId: p2.id, rechargeNo: p2.rechargeNo, amount: p2.amount, reused: true };
        }
      }
      const rc = await this.prisma.rechargeOrder.create({
        data: { rechargeNo: genRechargeNo(), userId, amount: tier.amount, status: 1, tierId: tier.id },
      });
      return { rechargeId: rc.id, rechargeNo: rc.rechargeNo, amount: rc.amount };
    } finally {
      await release();
    }
  }

  /** 发起微信支付（用户点“去支付”） */
  async pay(userId: number, rechargeId: number) {
    const rc = await this.prisma.rechargeOrder.findUnique({ where: { id: rechargeId } });
    if (!rc || rc.userId !== userId) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (rc.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    // 充值单 15 分钟过期（与 create 复用窗口同口径）：隔天翻旧单「继续支付」不再放行，
    // 引导重新发起。已付未回的单不在此拦（状态已是 2，上面已拒），回调丢失仍靠对账查单补账。
    if (Date.now() - new Date(rc.createdAt).getTime() > 15 * 60 * 1000) {
      throw new BizError(ErrorCode.ORDER_STATUS_INVALID, '充值单已过期，请重新发起充值');
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.openid) throw new BizError(ErrorCode.WX_SESSION_KEY_ERROR);
    const { payParams } = await this.payment.createJsapiRecharge(rc.rechargeNo, rc.amount, user.openid);
    return { rechargeId: rc.id, rechargeNo: rc.rechargeNo, amount: rc.amount, payParams };
  }

  // 我的充值记录
  async myRecharges(userId: number, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 50);
    const where = { userId };
    const [list, total] = await Promise.all([
      this.prisma.rechargeOrder.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.rechargeOrder.count({ where }),
    ]);
    return {
      list: list.map((r: any) => ({
        id: r.id, rechargeNo: r.rechargeNo, amount: r.amount, status: r.status,
        payTime: r.payTime, createdAt: r.createdAt,
      })),
      total, page, pageSize,
      hasMore: page * pageSize < total,
    };
  }
}
