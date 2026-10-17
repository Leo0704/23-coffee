import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { beijingDateOnlyToUtc, beijingYmdOfUtc } from '../../common/utils/beijing-time';
import { OrderService } from '../order/order.service';
import { MembershipService } from './membership.service';
import { MEMBER } from './membership.constants';
import { getLogger } from '../../common/logger/logger';

const logger = getLogger('Membership');

@Injectable()
export class MembershipAdminService {
  constructor(
    private prisma: PrismaService,
    private order: OrderService,
    private member: MembershipService,
  ) {}

  async listCoupons() {
    return this.prisma.coupon.findMany({ orderBy: [{ isActive: 'desc' }, { id: 'desc' }] });
  }

  async listGrantRules() {
    const rules = await this.prisma.grantRule.findMany({
      include: { coupon: { select: { id: true, name: true, type: true, discountCents: true, discountRate: true, isActive: true, showInMember: true } } },
    });
    return {
      list: rules.map((r: any) => ({
        ...r,
        startDate: beijingYmdOfUtc(r.startAt),
        endDate: beijingYmdOfUtc(r.endAt),
      })),
    };
  }

  async updateGrantRule(scene: string, dto: any) {
    const rule = await this.prisma.grantRule.findUnique({ where: { scene } });
    if (!rule) throw new BizError(ErrorCode.VALIDATION_ERROR, '发放规则不存在');
    const data: any = {};
    if (dto.isActive !== undefined) data.isActive = Number(dto.isActive) ? 1 : 0;
    if (dto.rewardType !== undefined) {
      const t = Number(dto.rewardType);
      if (![1, 2].includes(t)) throw new BizError(ErrorCode.VALIDATION_ERROR, '奖励类型只支持 1发券 / 2送积分');
      data.rewardType = t;
    }
    if (dto.couponId !== undefined) data.couponId = dto.couponId || null;
    const finalType = data.rewardType ?? rule.rewardType;
    if (finalType === 2) data.couponId = null;
    if (finalType === 1) data.pointsAmount = null;
    if (dto.pointsAmount !== undefined) data.pointsAmount = dto.pointsAmount || null;
    if (dto.customTitle !== undefined) data.customTitle = String(dto.customTitle || '').trim().slice(0, 32) || null;
    if (dto.customDesc !== undefined) data.customDesc = String(dto.customDesc || '').trim().slice(0, 200) || null;
    if (dto.sortOrder !== undefined) data.sortOrder = Math.max(0, Math.round(Number(dto.sortOrder) || 0));
    if (dto.params !== undefined) {
      // 按场景给白名单：普通玩法共用一组；门槛开关型（recharge_discount）只认 thresholdCents，
      // 且合并旧参数（否则整体覆盖会把门槛清掉）
      const isGate = scene === 'recharge_discount';
      const ALLOWED = isGate
        ? ['thresholdCents']
        : ['stepCents', 'monthlyCap', 'daysBefore', 'validDays', 'centsPerPoint'];
      const src = dto.params && typeof dto.params === 'object' && !Array.isArray(dto.params) ? dto.params : {};
      const clean: Record<string, number> = {};
      // 门槛型保留库里已有参数（白名单外的字段不丢）；普通玩法保持整体覆盖语义
      if (isGate && rule.params && typeof rule.params === 'object') {
        for (const [k, v] of Object.entries(rule.params as Record<string, unknown>)) {
          const n = Number(v);
          if (v != null && Number.isFinite(n) && n > 0) clean[k] = Math.round(n);
        }
      }
      for (const k of ALLOWED) {
        const v = Number(src[k]);
        if (src[k] != null && Number.isFinite(v) && v > 0) clean[k] = Math.round(v);
      }
      data.params = clean;
    }
    if (dto.startDate !== undefined) {
      const v = String(dto.startDate ?? '').trim();
      data.startAt = v ? beijingDateOnlyToUtc(v, false) : null;
    }
    if (dto.endDate !== undefined) {
      const v = String(dto.endDate ?? '').trim();
      data.endAt = v ? beijingDateOnlyToUtc(v, true) : null;
    }
    if (data.startAt && data.endAt && data.startAt.getTime() > data.endAt.getTime()) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '开始日期不能晚于结束日期');
    }
    if ((data.rewardType ?? rule.rewardType) === 1) {
      const cid = data.couponId !== undefined ? data.couponId : rule.couponId;
      if (!cid) throw new BizError(ErrorCode.VALIDATION_ERROR, '请选择要发放的优惠券');
      const c = await this.prisma.coupon.findUnique({ where: { id: cid } });
      if (!c) throw new BizError(ErrorCode.VALIDATION_ERROR, '所选优惠券不存在');
      if ((data.isActive ?? rule.isActive) === 1 && c.isActive !== 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '所选优惠券已停用，请先在券列表启用');
    } else if ((data.rewardType ?? rule.rewardType) === 2) {
      const amt = data.pointsAmount !== undefined ? data.pointsAmount : rule.pointsAmount;
      if (!amt || Number(amt) < 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '请设置发放的积分数量');
    }
    if ((data.isActive ?? rule.isActive) === 1 && (data.rewardType ?? rule.rewardType) === 1) {
      const cid = data.couponId !== undefined ? data.couponId : rule.couponId;
      if (cid) await this.prisma.coupon.updateMany({ where: { id: cid }, data: { showInMember: 1 } });
    }
    await this.prisma.grantRule.update({ where: { scene }, data });
    return { ok: true };
  }

  private assertCouponValid(dto: any) {
    const type = dto.type != null ? Number(dto.type) : null;
    if (type === 1 && (dto.thresholdCents == null || Number(dto.thresholdCents) < 1)) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '满减券需设置 ≥0.01 元的使用门槛');
    }
    if (type === 5 && (dto.discountRate == null || Number(dto.discountRate) <= 0 || Number(dto.discountRate) > 1)) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '折扣券折扣率需在 (0,1] 之间，如 0.88');
    }
    if (dto.discountCents != null && Number(dto.discountCents) < 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '优惠金额不能为负');
    if (dto.validDays != null && Number(dto.validDays) < 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '有效期不能少于 1 天');
    if (dto.perUserLimit != null && Number(dto.perUserLimit) < 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '每人限领不能少于 1 张');
    if (dto.name !== undefined && !String(dto.name ?? '').trim()) throw new BizError(ErrorCode.VALIDATION_ERROR, '券名称不能为空');
    // 商品兑换券（type=6）全链路不可消费：下单试算对 type=6 直接抛「兑换券暂请分开下单」，
    // 而单单/混合单都走同一入口，全后端也没有第二处核销它的代码，coupon.scope 从未被读取。
    // 后台却引导店主建这种券（充值档赠券），结果是顾客拿到一张永远用不了的死券。
    // 在核销语义真正实现之前，先不允许新建/改为该类型，避免继续产生死券。
    if (type === 6) {
      throw new BizError(
        ErrorCode.VALIDATION_ERROR,
        '商品兑换券暂未开放：免单件商品的核销语义还没实现，请改用满减券或无门槛券',
      );
    }
  }

  async createCoupon(dto: any) {
    this.assertCouponValid(dto);
    return this.prisma.coupon.create({
      data: {
        name: String(dto.name).trim(),
        type: dto.type,
        thresholdCents: dto.thresholdCents ?? null,
        discountCents: dto.discountCents ?? 0,
        discountRate: dto.discountRate ?? null,
        scope: dto.scope ?? null,
        validDays: dto.validDays,
        totalQuota: dto.totalQuota ?? null,
        remaining: dto.totalQuota ?? null,
        perUserLimit: dto.perUserLimit ?? 1,
        sponsor: 1,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        showInMember: Number(dto.showInMember) ? 1 : 0,
        isActive: 1,
      },
    });
  }

  async updateCoupon(id: number, dto: any) {
    this.assertCouponValid(dto);
    const data: any = {};
    for (const k of ['name', 'type', 'thresholdCents', 'discountCents', 'discountRate', 'validDays', 'totalQuota', 'perUserLimit']) {
      if (dto[k] !== undefined) data[k] = dto[k];
    }
    if (dto.scope !== undefined) data.scope = dto.scope || null;
    if (dto.expiresAt !== undefined) data.expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (dto.totalQuota !== undefined) data.remaining = dto.totalQuota;
    if (dto.showInMember !== undefined) data.showInMember = Number(dto.showInMember) ? 1 : 0;
    await this.prisma.coupon.update({ where: { id }, data });
    return { ok: true };
  }

  async toggleCoupon(id: number) {
    const c = await this.prisma.coupon.findUnique({ where: { id } });
    if (!c) throw new BizError(ErrorCode.VALIDATION_ERROR, '优惠券不存在');
    await this.prisma.coupon.update({ where: { id }, data: { isActive: c.isActive ? 0 : 1 } });
    return { ok: true };
  }

  async toggleShowInMember(id: number) {
    const c = await this.prisma.coupon.findUnique({ where: { id } });
    if (!c) throw new BizError(ErrorCode.VALIDATION_ERROR, '优惠券不存在');
    await this.prisma.coupon.update({ where: { id }, data: { showInMember: c.showInMember ? 0 : 1 } });
    return { ok: true, showInMember: c.showInMember ? 0 : 1 };
  }

  async deleteCoupon(id: number) {
    const c = await this.prisma.coupon.findUnique({ where: { id } });
    if (!c) throw new BizError(ErrorCode.VALIDATION_ERROR, '优惠券不存在');
    const [issued, orderUsed, groupUsed, tierRef, rechargeRef, ruleRef, prizeRef] = await Promise.all([
      this.prisma.userCoupon.count({ where: { couponId: id } }),
      this.prisma.order.count({ where: { couponId: id } }),
      this.prisma.orderGroup.count({ where: { couponId: id } }),
      this.prisma.rechargeTier.count({ where: { couponId: id } }),
      this.prisma.rechargeOrder.count({ where: { couponId: id } }),
      this.prisma.grantRule.count({ where: { couponId: id } }),
      this.prisma.lotteryPrize.count({ where: { couponId: id } }),
    ]);
    if (issued || orderUsed || groupUsed || tierRef || rechargeRef || ruleRef || prizeRef) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, (ruleRef || prizeRef) && !issued && !orderUsed && !groupUsed && !tierRef && !rechargeRef
          ? '该券被「发放规则」或「抽奖奖品」引用，请先在对应玩法里换选其它券，或直接停用该券'
          : '该券已被领取或用过，删除会让历史账目断链，请改用“停用”',);
    }
    await this.prisma.coupon.delete({ where: { id } });
    return { ok: true };
  }

  async issueCoupon(couponId: number, userIds: number[]) {
    const ids = [...new Set((userIds || []).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 20);
    if (!ids.length) throw new BizError(ErrorCode.VALIDATION_ERROR, '请填写要发放的用户 ID');
    const coupon = await this.prisma.coupon.findUnique({ where: { id: couponId } });
    if (!coupon || !coupon.isActive) throw new BizError(ErrorCode.VALIDATION_ERROR, '优惠券不存在或已停用');
    const now = new Date();
    if (coupon.expiresAt && coupon.expiresAt < now) throw new BizError(ErrorCode.VALIDATION_ERROR, '该券模板已过期');
    const validToByDays = new Date(now.getTime() + (coupon.validDays || 30) * 86400000);
    const validTo = coupon.expiresAt && coupon.expiresAt < validToByDays ? coupon.expiresAt : validToByDays;
    const users = await this.prisma.user.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true } });
    const found = new Set(users.map((u: any) => u.id));
    const issued: number[] = [];
    const skipped: { userId: number; reason: string }[] = [];
    for (const uid of ids) {
      if (!found.has(uid)) {
        skipped.push({ userId: uid, reason: '用户不存在' });
        continue;
      }
      const held = await this.prisma.userCoupon.count({ where: { userId: uid, couponId, status: { not: 4 } } });
      if (coupon.perUserLimit && held >= coupon.perUserLimit) {
        skipped.push({ userId: uid, reason: '已达每人限领' });
        continue;
      }
      if (coupon.remaining != null) {
        const r = await this.prisma.coupon.updateMany({
          where: { id: couponId, remaining: { gt: 0 } },
          data: { remaining: { decrement: 1 } },
        });
        if (r.count !== 1) {
          skipped.push({ userId: uid, reason: '发放总量已用完' });
          continue;
        }
      }
      const uc = await this.prisma.userCoupon.create({
        data: { userId: uid, couponId, status: 1, validFrom: now, validTo },
      });
      try {
        await this.prisma.grantLog.create({
          data: {
            source: 'manual', userId: uid, orderId: null, rechargeId: null, eventKey: null,
            rewardType: 1, couponId, userCouponId: uc.id, remark: '后台手动发券',
          },
        });
      } catch { /* 账本失败不回滚已发票 */ }
      issued.push(uid);
    }
    return { ok: true, issued: issued.length, skipped };
  }

  async getLotteryConfig() {
    let cfg = await this.prisma.lotteryConfig.findFirst();
    if (!cfg) {
      cfg = await this.prisma.lotteryConfig.create({
        data: { enabled: 0, drawCostType: 0, drawCostPoints: 100, chancesOnRegister: 1, chancesPerOrder: 1 },
      });
    }
    return cfg;
  }

  async updateLotteryConfig(dto: any) {
    let cfg = await this.prisma.lotteryConfig.findFirst();
    if (!cfg) cfg = await this.prisma.lotteryConfig.create({ data: { enabled: 0 } });
    const data: any = {};
    for (const k of ['enabled', 'drawCostType', 'drawCostPoints', 'chancesOnRegister', 'chancesPerOrder']) {
      if (dto[k] !== undefined) data[k] = Number(dto[k]);
    }
    if (data.drawCostType === 1 && (data.drawCostPoints == null || data.drawCostPoints < 1)) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '积分抽奖单次消耗须为 ≥1 的整数');
    }
    if (data.chancesOnRegister != null && data.chancesOnRegister < 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '注册赠送抽奖次数不能为负');
    if (data.chancesPerOrder != null && data.chancesPerOrder < 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '每单赠送抽奖次数不能为负');
    await this.prisma.lotteryConfig.update({ where: { id: cfg.id }, data });
    return { ok: true };
  }

  async listLotteryPrizes() {
    const list = await this.prisma.lotteryPrize.findMany({
      include: { coupon: { select: { id: true, name: true, type: true, isActive: true, thresholdCents: true, discountCents: true, discountRate: true } } },
      orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
    });
    return list.map((p: any) => ({
      ...p,
      coupon: p.coupon ?? null,
      couponInactive: p.type === 0 && (!p.coupon || p.coupon.isActive !== 1),
    }));
  }

  private async assertPrizeCoupon(dto: any, prevCouponId: number | null) {
    const cid = dto.couponId !== undefined ? dto.couponId : prevCouponId;
    if ((dto.type ?? 0) === 1) return;
    if (!cid) throw new BizError(ErrorCode.VALIDATION_ERROR, '券奖品需选择要发放的优惠券');
    const c = await this.prisma.coupon.findUnique({ where: { id: cid } });
    if (!c) throw new BizError(ErrorCode.VALIDATION_ERROR, '所选优惠券不存在');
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
    await this.assertPrizeWeightTotal(null, dto.weight ?? 10, (dto.enabled ?? 1) === 1);
    await this.assertPrizeCoupon(dto, null);
    return this.prisma.lotteryPrize.create({
      data: {
        name: dto.name,
        type: dto.type ?? 0,
        couponId: dto.type === 1 ? null : (dto.couponId ?? null),
        pointsAmount: dto.type === 1 ? (dto.pointsAmount ?? null) : null,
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
    const newType = dto.type !== undefined ? Number(dto.type) : prev.type;
    await this.assertPrizeCoupon(dto, prev.couponId);
    const data: any = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.type !== undefined) data.type = newType;
    if (newType === 1) {
      data.couponId = null;
      if (dto.pointsAmount !== undefined) data.pointsAmount = dto.pointsAmount ?? null;
    } else {
      data.pointsAmount = null;
      if (dto.couponId !== undefined) data.couponId = dto.couponId ?? null;
    }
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
    const tiers = await this.prisma.rechargeTier.findMany({ orderBy: [{ sortOrder: 'asc' }, { amount: 'asc' }] });
    const couponIds = [...new Set(tiers.map((t: any) => t.couponId).filter(Boolean))];
    const coupons = couponIds.length
      ? await this.prisma.coupon.findMany({ where: { id: { in: couponIds as number[] } }, select: { id: true, name: true } })
      : [];
    const nameById = new Map(coupons.map((c: any) => [c.id, c.name]));
    return tiers.map((t: any) => ({
      id: t.id, amount: t.amount, couponId: t.couponId, giftCount: t.giftCount,
      sortOrder: t.sortOrder, isActive: t.isActive,
      giftName: t.couponId ? (nameById.get(t.couponId) || '') : '',
    }));
  }

  async saveRechargeTier(_uid: number, dto: any) {
    const amount = Math.floor(Number(dto.amount));
    if (!Number.isFinite(amount) || amount <= 0 || amount % 100 !== 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '充值金额需为整元且 >0');
    const giftCount = dto.giftCount == null ? 1 : Math.max(0, Math.floor(Number(dto.giftCount)));
    const data: any = {
      amount,
      couponId: dto.couponId ? Math.floor(Number(dto.couponId)) : null,
      giftCount,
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

  async listRedeemItems() {
    const items = await this.prisma.redeemItem.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }] });
    if (!items.length) return [];
    const pids = [...new Set(items.map((i: any) => i.productId))];
    const prods = await this.prisma.product.findMany({ where: { id: { in: pids } }, select: { id: true, name: true, mainImages: true } });
    const nameById = new Map(prods.map((p: any) => [p.id, p.name]));
    const imgById = new Map(prods.map((p: any) => [p.id, Array.isArray(p.mainImages) ? p.mainImages[0] : '']));
    return items.map((it: any) => ({
      id: it.id, productId: it.productId, specName: it.specName, pointsCost: it.pointsCost,
      sortOrder: it.sortOrder, isActive: it.isActive,
      productName: nameById.get(it.productId) || '(商品已删)',
      image: imgById.get(it.productId) || '',
    }));
  }

  async saveRedeemItem(dto: any) {
    const pointsCost = Math.floor(Number(dto.pointsCost));
    if (!Number.isFinite(pointsCost) || pointsCost <= 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '积分需为正整数');
    const productId = Math.floor(Number(dto.productId));
    const p = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { categoryRel: { select: { preorder: true } } },
    });
    if (!p) throw new BizError(ErrorCode.VALIDATION_ERROR, '商品不存在');
    if (p.contactOnly === 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '定制款不支持积分兑换');
    if (p.categoryRel?.preorder === 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '需预约商品不支持积分兑换（兑换是到店即取）');
    const specName = dto.specName ? String(dto.specName) : null;
    if (specName && p.specType === 2 && p.specConfig) {
      const ok = (p.specConfig as Array<{ name?: string }>).some((s) => s.name === specName);
      if (!ok) throw new BizError(ErrorCode.VALIDATION_ERROR, '该商品没有此规格');
    }
    const data: any = {
      shopId: p.shopId,
      productId,
      specName,
      pointsCost,
      sortOrder: Number(dto.sortOrder) || 0,
      isActive: dto.isActive == null ? 1 : (dto.isActive ? 1 : 0),
    };
    if (dto.id) {
      const id = Math.floor(Number(dto.id));
      const old = await this.prisma.redeemItem.findUnique({ where: { id } });
      if (!old) throw new BizError(ErrorCode.VALIDATION_ERROR, '兑换项不存在');
      if (dto.sortOrder == null) data.sortOrder = old.sortOrder;
      if (dto.isActive == null) data.isActive = old.isActive;
      await this.prisma.redeemItem.update({ where: { id }, data });
      return { ok: true };
    }
    const it = await this.prisma.redeemItem.create({ data });
    return { id: it.id };
  }

  async toggleRedeemItem(id: number) {
    const it = await this.prisma.redeemItem.findUnique({ where: { id } });
    if (!it) throw new BizError(ErrorCode.VALIDATION_ERROR, '兑换项不存在');
    await this.prisma.redeemItem.update({ where: { id }, data: { isActive: it.isActive ? 0 : 1 } });
    return { ok: true };
  }

  async deleteRedeemItem(id: number) {
    await this.prisma.redeemItem.delete({ where: { id } });
    return { ok: true };
  }

  async listRedeemOrders(status?: number, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 50);
    const where: any = { redeemItemId: { not: null }, deletedAt: null };
    if (status) where.status = status;
    const [list, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { items: { select: { productSnapshot: true, specName: true } }, user: { select: { id: true, nickname: true } } },
      }),
      this.prisma.order.count({ where }),
    ]);
    return {
      list: list.map((o: any) => ({
        id: o.id, orderNo: o.orderNo, status: o.status, pickupCode: o.pickupCode,
        pointsUsed: o.pointsUsed, createdAt: o.createdAt,
        nickname: o.user?.nickname || '顾客', userId: o.user?.id,
        name: o.items?.[0]?.productSnapshot?.name || '', specName: o.items?.[0]?.specName || null,
      })),
      total, page, pageSize, hasMore: page * pageSize < total,
    };
  }

  async voidRedeemOrder(uid: number, id: number) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { items: { select: { productId: true, qty: true } } },
    });
    if (!order) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (!order.redeemItemId) throw new BizError(ErrorCode.VALIDATION_ERROR, '只能作废积分兑换单');
    if (order.status !== 2) throw new BizError(ErrorCode.VALIDATION_ERROR, '只能作废已兑换、尚未完成的兑换单');
    const u = await this.prisma.order.updateMany({
      where: { id: order.id, status: 2 },
      data: { status: 10, cancelledAt: new Date() },
    });
    if (u.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
    const items = (order.items || []).map((it: any) => ({ productId: it.productId, qty: it.qty }));
    try {
      await this.order.restoreAfterPaidRefund(order, items);
    } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'void-redeem-order restore');
    }
    await this.prisma.orderStatusLog.create({
      data: { orderId: order.id, fromStatus: 2, toStatus: 10, operatorType: 3, operatorId: uid, note: 'admin-redeem-void' },
    });
    if (order.pointsUsed > 0) {
      try {
        await this.member.addPoints(order.userId, order.pointsUsed, MEMBER.POINT_REFUND, order.id, '兑换单作废退回积分');
      } catch (e: any) {
        logger.error({ orderId: order.id, err: e?.message || e }, 'void-redeem-order points-return');
      }
    }
    return { ok: true };
  }

  async rechargeBalance(operatorId: number, userId: number, amount: number, note?: string) {
    const cents = Math.round(Number(amount));
    if (!Number.isFinite(cents) || cents <= 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '充值金额须大于 0');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw new BizError(ErrorCode.VALIDATION_ERROR, '用户不存在');
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { balance: { increment: cents } } }),
      this.prisma.balanceLog.create({
        data: { userId, amount: cents, type: 1, operatorId, remark: note || '后台充值' },
      }),
    ]);
    return { ok: true };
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
        data: { userId, amount: cents, type: 4, operatorId, remark: note },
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
