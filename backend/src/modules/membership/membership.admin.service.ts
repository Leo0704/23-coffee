import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { beijingYmdOfUtc } from '../../common/utils/beijing-time';
import { genRechargeNo } from '../../common/utils/id';
import { MEMBER } from './membership.constants';
import { LOTTERY_PRIZE_TYPES, MAX_LOTTERY_BOX_SLOTS } from './membership.lottery';
import { PRIZE_TYPE } from './membership.constants';
import { OrderService } from '../order/order.service';
import { MembershipService } from './membership.service';


@Injectable()
export class MembershipAdminService {
  constructor(
    private prisma: PrismaService,
    private order: OrderService,
    private member: MembershipService,
  ) {}

  /** 会员参数（后台可改：入会门槛 / 每杯立减 / 每杯封顶） */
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
      orderOffCents: '每杯立减',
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
      if (dto[k] === undefined) continue;
      const enabled = Number(dto[k]);
      if (![0, 1].includes(enabled)) throw new BizError(ErrorCode.VALIDATION_ERROR, '活动开关只能为 0 或 1');
      data[k] = enabled;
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

  /** 当前箱进度 + 本月实际返余额；accrued/remaining 仅保留给旧接口调用方。 */
  async getLotteryBudget(month?: string) {
    const ymd = beijingYmdOfUtc(new Date());
    const m = month && /^\d{4}-\d{2}$/.test(String(month)) ? String(month) : ymd.slice(0, 7);
    const [year, mon] = m.split('-').map(Number);
    const from = new Date(Date.UTC(year, mon - 1, 1, -8));
    const to = new Date(Date.UTC(year, mon, 1, -8));
    const [row, draws, wonAgg, revenueAgg, freeOrders, gifts, box] = await Promise.all([
      this.prisma.lotteryBudget.findUnique({ where: { month: m } }),
      this.prisma.lotteryDrawLog.count({ where: { month: m } }),
      this.prisma.lotteryDrawLog.aggregate({ where: { month: m, amountCents: { gt: 0 } }, _sum: { amountCents: true } }),
      // 用「这笔支付是否发了抽奖票」口径：会员身份是当前值，事后入会/账号合并会改写历史归属
      this.prisma.order.aggregate({
        where: {
          status: { in: [2, 8] },
          paidAmount: { gt: 0 },
          payTime: { gte: from, lt: to },
          lotteryGranted: 1,
        },
        _sum: { paidAmount: true },
      }),
      this.prisma.lotteryDrawLog.count({ where: { month: m, prizeType: 1 } }),
      this.prisma.lotteryDrawLog.count({ where: { month: m, prizeType: 4 } }),
      this.prisma.lotteryBox.findFirst({ where: { status: 1 }, orderBy: { id: 'desc' } }),
    ]);
    const accrued = row?.accruedCents ?? 0;
    const used = row?.usedCents ?? 0;
    const wonCents = wonAgg._sum.amountCents ?? 0;
    const memberRevenueCents = revenueAgg._sum.paidAmount ?? 0;
    let boxView: any = null;
    if (box) {
      const [freeOrderTotal, freeOrderRemaining, giftTotal, giftRemaining] = await Promise.all([
        this.prisma.lotteryBoxSlot.count({ where: { boxId: box.id, prizeType: 1 } }),
        this.prisma.lotteryBoxSlot.count({ where: { boxId: box.id, prizeType: 1, status: 1 } }),
        this.prisma.lotteryBoxSlot.count({ where: { boxId: box.id, prizeType: 4 } }),
        this.prisma.lotteryBoxSlot.count({ where: { boxId: box.id, prizeType: 4, status: 1 } }),
      ]);
      boxView = {
        round: box.round,
        totalSlots: box.totalSlots,
        remainingSlots: box.remainingSlots,
        drawnSlots: box.totalSlots - box.remainingSlots,
        freeOrderTotal,
        freeOrderRemaining,
        giftTotal,
        giftRemaining,
      };
    }
    return {
      month: m,
      accruedCents: accrued,
      usedCents: used,
      remainingCents: Math.max(0, accrued - used),
      draws,
      wonCents,
      memberRevenueCents,
      cashRatioBp: memberRevenueCents > 0 ? Math.round((wonCents / memberRevenueCents) * 10000) : null,
      freeOrders,
      gifts,
      box: boxView,
    };
  }

  async listLotteryPrizes() {
    const list = await this.prisma.lotteryPrize.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
    });
    return list;
  }

  /** 奖品字段校验：金额用「分」，每箱张数为正整数；旧 weight/stock 入参不再生效。 */
  private normalizePrize(dto: any, prev?: any): any {
    const type = Number(dto.type ?? prev?.type ?? 0);
    if (![0, 1, 2, 4].includes(type)) throw new BizError(ErrorCode.VALIDATION_ERROR, '奖品类型不合法');
    const boxCount = Number(dto.boxCount ?? prev?.boxCount ?? 1);
    if (!Number.isInteger(boxCount) || boxCount < 1 || boxCount > 200) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '每箱张数需为 1～200 的整数');
    }
    const cents = (v: any, label: string, optional = false): number | null => {
      if (v === null || v === undefined || v === '') {
        if (optional) return null;
        throw new BizError(ErrorCode.VALIDATION_ERROR, `${label}不能为空`);
      }
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < 0) throw new BizError(ErrorCode.VALIDATION_ERROR, `${label}需为 ≥0 的整数（分）`);
      return n;
    };
    const out: any = { type, boxCount, amountCents: null, minCents: null, maxCents: null, capCents: null, giftDesc: null };
    if (type === 0) {
      const amount = cents(dto.amountCents ?? prev?.amountCents, '固定红包金额');
      if (!amount) throw new BizError(ErrorCode.VALIDATION_ERROR, '固定红包金额需大于 0');
      out.amountCents = amount;
    } else if (type === 1) {
      // 免单必须封顶：月预算硬控已经取消，留空不封顶 = 可能返整单实付（大额单也无上限）
      out.capCents = dto.capCents === undefined ? (prev?.capCents ?? null) : cents(dto.capCents, '免单封顶');
      if (!out.capCents || out.capCents <= 0) {
        throw new BizError(ErrorCode.VALIDATION_ERROR, '免单封顶必须大于 0（月预算不再兜底，不能留空）');
      }
    } else if (type === 2) {
      const min = cents(dto.minCents ?? prev?.minCents, '随机下限');
      const max = cents(dto.maxCents ?? prev?.maxCents, '随机上限');
      if (!min || !max || max < min) throw new BizError(ErrorCode.VALIDATION_ERROR, '随机红包需满足 0 < 下限 ≤ 上限');
      out.minCents = min;
      out.maxCents = max;
    } else if (type === 4) {
      const desc = String(dto.giftDesc ?? prev?.giftDesc ?? '').trim();
      if (desc.length > 120) throw new BizError(ErrorCode.VALIDATION_ERROR, '礼品说明不能超过 120 个字');
      out.giftDesc = desc || null;
    }
    return out;
  }

  private normalizePrizeName(v: any): string {
    const name = String(v ?? '').trim();
    if (!name) throw new BizError(ErrorCode.VALIDATION_ERROR, '奖品名称不能为空');
    if (name.length > 64) throw new BizError(ErrorCode.VALIDATION_ERROR, '奖品名称不能超过 64 个字');
    return name;
  }

  /** 每箱总张数上限：后台保存时就挡住，避免等顾客抽奖时才报「配置异常」。 */
  private async assertBoxTotal(nextCount: number, nextEnabled: boolean, oldCount = 0, oldEnabled = false) {
    const rows = await this.prisma.lotteryPrize.findMany({
      where: { enabled: 1, type: { in: [...LOTTERY_PRIZE_TYPES] } },
      select: { boxCount: true },
    });
    const current = rows.reduce((s: number, p: any) => s + Math.max(0, Number(p.boxCount) || 0), 0);
    const next = current
      - (oldEnabled ? Math.max(0, Number(oldCount) || 0) : 0)
      + (nextEnabled ? Math.max(0, Number(nextCount) || 0) : 0);
    // 只在「变更后更大且超限」时拦：已经超限时，店主必须能停用/调小来把总量降回来
    if (next > MAX_LOTTERY_BOX_SLOTS && next > current) {
      throw new BizError(
        ErrorCode.VALIDATION_ERROR,
        `每箱总张数不能超过 ${MAX_LOTTERY_BOX_SLOTS}（按当前配置会变成 ${next} 张）`,
      );
    }
  }

  async createLotteryPrize(dto: any) {
    const fields = this.normalizePrize(dto);
    const enabled = Number(dto.enabled ?? 1) === 1 ? 1 : 0;
    await this.assertBoxTotal(Number(fields.boxCount), enabled === 1);
    return this.prisma.lotteryPrize.create({
      data: {
        name: this.normalizePrizeName(dto.name),
        ...fields,
        enabled,
        sortOrder: dto.sortOrder ?? 0,
      },
    });
  }

  async updateLotteryPrize(id: number, dto: any) {
    const prev = await this.prisma.lotteryPrize.findUnique({ where: { id } });
    if (!prev) throw new BizError(ErrorCode.VALIDATION_ERROR, '奖品不存在');
    const fields = this.normalizePrize(dto, prev);
    const enabled = dto.enabled !== undefined
      ? (Number(dto.enabled) === 1 ? 1 : 0)
      : (prev.enabled ? 1 : 0);
    await this.assertBoxTotal(Number(fields.boxCount), enabled === 1, Number(prev.boxCount) || 0, prev.enabled === 1);
    const data: any = { ...fields };
    if (dto.name !== undefined) data.name = this.normalizePrizeName(dto.name);
    if (dto.enabled !== undefined) data.enabled = enabled;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    await this.prisma.lotteryPrize.update({ where: { id }, data });
    return { ok: true };
  }

  async toggleLotteryPrize(id: number) {
    const p = await this.prisma.lotteryPrize.findUnique({ where: { id } });
    if (!p) throw new BizError(ErrorCode.VALIDATION_ERROR, '奖品不存在');
    if (!p.enabled && Number(p.type) === 3) throw new BizError(ErrorCode.VALIDATION_ERROR, '谢谢参与已停用，请新建有效奖品');
    const next = p.enabled ? 0 : 1;
    // 启用时校验总量；停用永远允许（否则总量超限时连降下来的操作都做不了）
    if (next === 1) await this.assertBoxTotal(Number(p.boxCount) || 0, true, Number(p.boxCount) || 0, p.enabled === 1);
    await this.prisma.lotteryPrize.update({ where: { id }, data: { enabled: next } });
    return { ok: true };
  }

  resetLotteryBox() {
    return this.member.resetLotteryBox();
  }

  async deleteLotteryPrize(id: number) {
    await this.prisma.lotteryPrize.delete({ where: { id } });
    return { ok: true };
  }

  /** 实物礼品台账（后台核销用）：默认看待领取，可按 1/2 过滤。 */
  async listLotteryGifts(statusRaw?: string, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const status = statusRaw === undefined || statusRaw === '' ? undefined : Number(statusRaw);
    const where: any = { prizeType: PRIZE_TYPE.GIFT };
    if (status === 1 || status === 2) where.giftStatus = status;
    const [list, total] = await Promise.all([
      this.prisma.lotteryDrawLog.findMany({
        where,
        orderBy: [{ giftStatus: 'asc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, userId: true, orderId: true, prizeName: true, giftDesc: true,
          giftStatus: true, createdAt: true, claimedAt: true,
        },
      }),
      this.prisma.lotteryDrawLog.count({ where }),
    ]);
    const ids = [...new Set(list.map((x: any) => Number(x.userId)).filter((n: number) => n > 0))];
    const users = ids.length
      ? await this.prisma.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, nickname: true, phoneTail: true },
        })
      : [];
    const byId = new Map(users.map((u: any) => [u.id, u]));
    return {
      list: list.map((x: any) => ({
        ...x,
        nickname: byId.get(x.userId)?.nickname || '',
        phoneTail: byId.get(x.userId)?.phoneTail || '',
      })),
      total, page, pageSize, hasMore: page * pageSize < total,
    };
  }

  /** 店主当面把礼品交给顾客后核销；只允许 1→2，重复点击不会重复计数。 */
  async claimLotteryGift(id: number, _operatorId: number) {
    const updated = await this.prisma.lotteryDrawLog.updateMany({
      where: { id, prizeType: PRIZE_TYPE.GIFT, giftStatus: 1 },
      data: { giftStatus: 2, claimedAt: new Date() },
    });
    if (updated.count === 1) return { ok: true, id, giftStatus: 2 };
    const log = await this.prisma.lotteryDrawLog.findFirst({
      where: { id, prizeType: PRIZE_TYPE.GIFT },
      select: { giftStatus: true },
    });
    if (log?.giftStatus === 2) throw new BizError(ErrorCode.VALIDATION_ERROR, '这份礼品已经核销过了');
    throw new BizError(ErrorCode.VALIDATION_ERROR, '礼品记录不存在');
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
