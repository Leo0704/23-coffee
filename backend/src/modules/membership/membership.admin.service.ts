import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { beijingYmdOfUtc } from '../../common/utils/beijing-time';
import { genRechargeNo } from '../../common/utils/id';
import { MEMBER } from './membership.constants';
import { OrderService } from '../order/order.service';
import { MembershipService } from './membership.service';


@Injectable()
export class MembershipAdminService {
  constructor(
    private prisma: PrismaService,
    private order: OrderService,
    private member: MembershipService,
  ) {}

  /** 会员参数（后台可改：入会门槛 / 每单立减 / 每杯封顶） */
  async getMemberConfig() {
    let cfg = await this.prisma.memberConfig.findUnique({ where: { id: 1 } });
    if (!cfg) {
      cfg = await this.prisma.memberConfig.create({ data: { id: 1 } });
    }
    return cfg;
  }

  async updateMemberConfig(dto: any) {
    const data: any = {};
    const map: Record<string, string> = {
      memberThresholdCents: '入会门槛',
      orderOffCents: '每单立减',
      freeCupCapCents: '每杯封顶',
    };
    for (const [k, label] of Object.entries(map)) {
      if (dto[k] === undefined) continue;
      const n = Math.round(Number(dto[k]));
      if (!Number.isFinite(n) || n < 0) throw new BizError(ErrorCode.VALIDATION_ERROR, `${label}需为 ≥0 的整数（分）`);
      data[k] = n;
    }
    await this.getMemberConfig();
    await this.prisma.memberConfig.update({ where: { id: 1 }, data });
    return { ok: true };
  }

  async getLotteryConfig() {
    let cfg = await this.prisma.lotteryConfig.findFirst();
    if (!cfg) {
      cfg = await this.prisma.lotteryConfig.create({ data: { enabled: 0 } });
    }
    return cfg;
  }

  async updateLotteryConfig(dto: any) {
    let cfg = await this.prisma.lotteryConfig.findFirst();
    if (!cfg) cfg = await this.prisma.lotteryConfig.create({ data: { enabled: 0 } });
    const data: any = {};
    for (const k of ['enabled']) {
      if (dto[k] !== undefined) data[k] = Number(dto[k]);
    }
    for (const k of ['marginRateBp', 'extractRateBp']) {
      if (dto[k] !== undefined) {
        const n = Number(dto[k]);
        if (!Number.isFinite(n) || n < 0 || n > 10000) {
          throw new BizError(ErrorCode.VALIDATION_ERROR, `${k === 'marginRateBp' ? '毛利率' : '提取比例'}需在 0 ~ 10000（万分比，6000 = 60%）`);
        }
        data[k] = Math.round(n);
      }
    }
    await this.prisma.lotteryConfig.update({ where: { id: cfg.id }, data });
    return { ok: true };
  }

  /** 本月奖池看板：预算（accrued）/已发（used）/剩余，外加抽奖次数与中奖金额 */
  async getLotteryBudget(month?: string) {
    const ymd = beijingYmdOfUtc(new Date()); // 形如 2026-12-08
    const m = month && /^\d{4}-\d{2}$/.test(String(month)) ? String(month) : ymd.slice(0, 7);
    const [row, draws, wonAgg] = await Promise.all([
      this.prisma.lotteryBudget.findUnique({ where: { month: m } }),
      this.prisma.lotteryDrawLog.count({ where: { month: m } }),
      this.prisma.lotteryDrawLog.aggregate({ where: { month: m, amountCents: { gt: 0 } }, _sum: { amountCents: true } }),
    ]);
    const accrued = row?.accruedCents ?? 0;
    const used = row?.usedCents ?? 0;
    return {
      month: m,
      accruedCents: accrued,
      usedCents: used,
      remainingCents: Math.max(0, accrued - used),
      draws,
      wonCents: wonAgg._sum.amountCents ?? 0,
    };
  }

  async listLotteryPrizes() {
    const list = await this.prisma.lotteryPrize.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
    });
    return list;
  }

  /** 奖品字段校验：金额一律用「分」，避免前后端小数换算误差 */
  private normalizePrize(dto: any, prev?: any): any {
    const type = Number(dto.type ?? prev?.type ?? 0);
    if (![0, 1, 2, 3].includes(type)) throw new BizError(ErrorCode.VALIDATION_ERROR, '奖品类型不合法');
    const cents = (v: any, label: string, optional = false): number | null => {
      if (v === null || v === undefined || v === '') {
        if (optional) return null;
        throw new BizError(ErrorCode.VALIDATION_ERROR, `${label}不能为空`);
      }
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < 0) throw new BizError(ErrorCode.VALIDATION_ERROR, `${label}需为 ≥0 的整数（分）`);
      return n;
    };
    const out: any = { type, amountCents: null, minCents: null, maxCents: null, capCents: null };
    if (type === 0) {
      const amount = cents(dto.amountCents ?? prev?.amountCents, '立减金额');
      if (!amount) throw new BizError(ErrorCode.VALIDATION_ERROR, '立减金额需大于 0');
      out.amountCents = amount;
    } else if (type === 1) {
      out.capCents = dto.capCents === undefined ? (prev?.capCents ?? null) : cents(dto.capCents, '免单封顶', true);
    } else if (type === 2) {
      const min = cents(dto.minCents ?? prev?.minCents, '随机下限');
      const max = cents(dto.maxCents ?? prev?.maxCents, '随机上限');
      if (!min || !max || max < min) throw new BizError(ErrorCode.VALIDATION_ERROR, '神秘奖需满足 0 < 下限 ≤ 上限');
      out.minCents = min;
      out.maxCents = max;
    }
    return out;
  }

  private async assertPrizeWeightTotal(id: number | null, newWeight: number, enabled: boolean) {
    if (!enabled || !Number.isFinite(Number(newWeight))) return;
    const others = await this.prisma.lotteryPrize.findMany({
      where: { enabled: 1, ...(id != null ? { id: { not: id } } : {}) },
      select: { weight: true },
    });
    const total = others.reduce((s: number, p: any) => s + (Number(p.weight) || 0), 0) + Number(newWeight);
    if (total > 100) throw new BizError(ErrorCode.VALIDATION_ERROR, `启用奖品概率合计不能超过 100%（含本奖品共 ${total}%）`);
  }

  // 奖品份数库存入参校验：null/undefined = 不限量；给了就必须是 ≥0 的整数
  //（负数会让条件扣减 where stock>{gt:0} 永不成立，表现为该奖品静默永不中奖，极难排查）
  private normalizePrizeStock(v: any): number | null {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '奖品库存需为空（不限量）或 ≥0 的整数');
    }
    return n;
  }

  async createLotteryPrize(dto: any) {
    const fields = this.normalizePrize(dto);
    await this.assertPrizeWeightTotal(null, dto.weight ?? 10, (dto.enabled ?? 1) === 1);
    return this.prisma.lotteryPrize.create({
      data: {
        name: dto.name,
        ...fields,
        weight: dto.weight ?? 10,
        stock: this.normalizePrizeStock(dto.stock),
        enabled: dto.enabled ?? 1,
        sortOrder: dto.sortOrder ?? 0,
      },
    });
  }

  async updateLotteryPrize(id: number, dto: any) {
    const prev = await this.prisma.lotteryPrize.findUnique({ where: { id } });
    if (!prev) throw new BizError(ErrorCode.VALIDATION_ERROR, '奖品不存在');
    await this.assertPrizeWeightTotal(
      id,
      dto.weight != null ? Number(dto.weight) : Number(prev.weight || 0),
      dto.enabled !== undefined ? Number(dto.enabled) === 1 : prev.enabled === 1,
    );
    const fields = this.normalizePrize(dto, prev);
    const data: any = { ...fields };
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.weight !== undefined) data.weight = dto.weight;
    if (dto.stock !== undefined) data.stock = this.normalizePrizeStock(dto.stock);
    if (dto.enabled !== undefined) data.enabled = dto.enabled;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    await this.prisma.lotteryPrize.update({ where: { id }, data });
    return { ok: true };
  }

  async toggleLotteryPrize(id: number) {
    const p = await this.prisma.lotteryPrize.findUnique({ where: { id } });
    if (!p) throw new BizError(ErrorCode.VALIDATION_ERROR, '奖品不存在');
    await this.prisma.lotteryPrize.update({ where: { id }, data: { enabled: p.enabled ? 0 : 1 } });
    return { ok: true };
  }

  async deleteLotteryPrize(id: number) {
    await this.prisma.lotteryPrize.delete({ where: { id } });
    return { ok: true };
  }

  async listRechargeTiers() {
    return this.prisma.rechargeTier.findMany({ orderBy: [{ sortOrder: 'asc' }, { amount: 'asc' }] });
  }

  async saveRechargeTier(_uid: number, dto: any) {
    const amount = Math.floor(Number(dto.amount));
    if (!Number.isFinite(amount) || amount <= 0 || amount % 100 !== 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '充值金额需为整元且 >0');
    // RechargeTier 只有 amount/sortOrder/isActive 三列（couponId/giftCount 已被 migration 删除），
    // 传旧字段 Prisma 会抛 Unknown argument → 接口 500。
    const data: any = {
      amount,
      sortOrder: Number(dto.sortOrder) || 0,
      isActive: dto.isActive == null ? 1 : (dto.isActive ? 1 : 0),
    };
    if (dto.id) {
      const id = Math.floor(Number(dto.id));
      const old = await this.prisma.rechargeTier.findUnique({ where: { id } });
      if (!old) throw new BizError(ErrorCode.VALIDATION_ERROR, '充值档不存在');
      if (dto.sortOrder == null) data.sortOrder = old.sortOrder;
      if (dto.isActive == null) data.isActive = old.isActive;
      await this.prisma.rechargeTier.update({ where: { id }, data });
      return { ok: true };
    }
    const t = await this.prisma.rechargeTier.create({ data });
    return { id: t.id };
  }

  async toggleRechargeTier(id: number) {
    const t = await this.prisma.rechargeTier.findUnique({ where: { id } });
    if (!t) throw new BizError(ErrorCode.VALIDATION_ERROR, '充值档不存在');
    await this.prisma.rechargeTier.update({ where: { id }, data: { isActive: t.isActive ? 0 : 1 } });
    return { ok: true };
  }

  async deleteRechargeTier(id: number) {
    const used = await this.prisma.rechargeOrder.count({ where: { tierId: id } });
    if (used > 0) {
      await this.prisma.rechargeTier.update({ where: { id }, data: { isActive: 0 } });
      return { ok: true, disabled: true };
    }
    await this.prisma.rechargeTier.delete({ where: { id } });
    return { ok: true };
  }

  /** 后台线下充值：按「会员充值」处理，与在线充值走同一套 unlockMembership（达门槛升会员 + 首杯 + 老带新）。
   *  写 RechargeOrder 让后台流水和在线充值一样可追溯；becameMember=false 只表示没升级，钱已收，不能回滚。 */
  async rechargeBalance(operatorId: number, userId: number, amount: number, note?: string) {
    const cents = Math.round(Number(amount));
    if (!Number.isFinite(cents) || cents <= 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '充值金额须大于 0');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw new BizError(ErrorCode.VALIDATION_ERROR, '用户不存在');
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.user.update({ where: { id: userId }, data: { balance: { increment: cents } } });
      await tx.balanceLog.create({
        data: { userId, amount: cents, type: MEMBER.BALANCE_RECHARGE, operatorId, remark: note || '后台充值' },
      });
      // 线下实收现金：钱已经进抽屉，先落充值单；未达门槛/已是会员也照写，不回滚
      await tx.rechargeOrder.create({
        data: { rechargeNo: genRechargeNo(), userId, amount: cents, status: 2, payTime: new Date(), tierId: null },
      });
      const m = await this.member.unlockMembership(tx, userId, cents);
      return { ok: true, becameMember: m.becameMember, invitedBy: m.invitedBy };
    });
  }

  async adjustBalance(operatorId: number, userId: number, amount: number, note: string) {
    const cents = Math.round(Number(amount));
    if (!Number.isFinite(cents) || cents === 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '调整金额不能为 0');
    if (!String(note || '').trim()) throw new BizError(ErrorCode.VALIDATION_ERROR, '请填写调整原因');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw new BizError(ErrorCode.VALIDATION_ERROR, '用户不存在');
    // 负调必须「带条件原子扣减」：原来先查余额、再无条件 increment，是 check-then-act，
    // 两笔并发负调能同时通过校验把余额扣穿下限（实测：余额 1000 两笔 -1000 → -1000）。
    const ok = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const r = await tx.user.updateMany({
        where: cents < 0 ? { id: userId, balance: { gte: -cents } } : { id: userId },
        data: { balance: { increment: cents } },
      });
      if (r.count !== 1) return false;
      await tx.balanceLog.create({
        data: { userId, amount: cents, type: MEMBER.BALANCE_ADJUST, operatorId, remark: note },
      });
      return true;
    });
    if (!ok) {
      // 加钱失败只可能是「用户不存在/被并发删」，报「余额不足」会让人查错方向
      throw new BizError(
        ErrorCode.VALIDATION_ERROR,
        cents < 0 ? '余额不足' : '该会员不存在或已被删除，请刷新后重试',
      );
    }
    return { ok: true };
  }
}
