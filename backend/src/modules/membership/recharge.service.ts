import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';
import { genRechargeNo } from '../../common/utils/id';
import { PaymentService } from '../payment/payment.service';

@Injectable()
export class RechargeService {
  constructor(
    private prisma: PrismaService,
    private payment: PaymentService,
  ) {}

  // 启用的充值档位（小程序充值页展示）
  async listTiers() {
    const tiers = await this.prisma.rechargeTier.findMany({
      where: { isActive: 1 },
      orderBy: [{ sortOrder: 'asc' }, { amount: 'asc' }],
    });
    const couponIds = [...new Set(tiers.map((t: any) => t.couponId).filter(Boolean))];
    const coupons = couponIds.length
      ? await this.prisma.coupon.findMany({ where: { id: { in: couponIds } }, select: { id: true, name: true } })
      : [];
    const nameById = new Map(coupons.map((c: any) => [c.id, c.name]));
    return tiers.map((t: any) => ({
      id: t.id,
      amount: t.amount,
      giftCount: t.giftCount,
      giftName: t.couponId ? (nameById.get(t.couponId) || '赠券') : null,
    }));
  }

  // 创建充值单（须已绑手机号——钱要落到真实会员头上）
  async create(userId: number, tierId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BizError(ErrorCode.MEMBER_NOT_FOUND);
    if (!user.phoneEncrypted) throw new BizError(ErrorCode.PHONE_VERIFICATION_FAILED); // 未绑手机号不能充值
    const tier = await this.prisma.rechargeTier.findUnique({ where: { id: tierId } });
    if (!tier || tier.isActive !== 1) throw new BizError(ErrorCode.RECHARGE_TIER_NOT_FOUND);
    // 防重复发起：15 分钟内同档位未完成的单直接复用——用户「支付成功但回调未落地」后重试
    // 时不再新建一单二次扣款（原有单微信侧也只会付一次）
    const pend = await this.prisma.rechargeOrder.findFirst({
      where: { userId, status: 1, tierId: tier.id, createdAt: { gte: new Date(Date.now() - 15 * 60 * 1000) } },
      orderBy: { id: 'desc' },
    });
    if (pend) {
      return { rechargeId: pend.id, rechargeNo: pend.rechargeNo, amount: pend.amount, reused: true };
    }
    const rc = await this.prisma.rechargeOrder.create({
      data: {
        rechargeNo: genRechargeNo(), userId, amount: tier.amount, status: 1, tierId: tier.id,
        // 赠券快照：支付到账（可能几分钟后）时按此刻配置发券，不受期间改档/停档影响
        couponId: tier.couponId ?? null,
        giftCount: tier.couponId ? (tier.giftCount ?? 1) : 0,
      },
    });
    return { rechargeId: rc.id, rechargeNo: rc.rechargeNo, amount: rc.amount };
  }

  /** 发起微信支付（用户点“去支付”） */
  async pay(userId: number, rechargeId: number) {
    const rc = await this.prisma.rechargeOrder.findUnique({ where: { id: rechargeId } });
    if (!rc || rc.userId !== userId) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (rc.status !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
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
