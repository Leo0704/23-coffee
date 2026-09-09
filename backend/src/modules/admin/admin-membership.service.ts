// admin 会员引擎域：会员列表/详情、手动调分/发券、等级配置、券模板 CRUD、规则 CRUD、执行流水、看板。
// 全部走 assertAdmin 之后的 controller 层；写操作留痕（operatorId/note）。

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Errors } from '../../common/utils/business';
import { decryptPhone } from './admin.helpers';
import { MembershipService } from '../membership/membership.service';

@Injectable()
export class AdminMembershipService {
  constructor(
    private prisma: PrismaService,
    private membership: MembershipService,
  ) {}

  // ── 会员列表 / 详情 ──────────────────────────────

  async listMembers(params: { keyword?: string; levelId?: number; sort?: string; page?: number; pageSize?: number }) {
    const page = Math.max(1, params.page || 1);
    const pageSize = Math.min(50, params.pageSize || 20);
    const where: any = { phoneEncrypted: { not: null }, deletedAt: null, role: { not: 2 } };
    if (params.keyword) {
      const kw = params.keyword.trim();
      where.OR = [{ nickname: { contains: kw } }, { phoneTail: kw.replace(/\D/g, '').slice(-4) || kw }];
    }
    if (params.levelId) where.memberAccount = { levelId: params.levelId };
    const orderByMap: Record<string, any[]> = {
      spent: [{ memberAccount: { totalSpent: 'desc' } }],
      points: [{ memberAccount: { points: 'desc' } }],
      growth: [{ memberAccount: { growthValue: 'desc' } }],
      recent: [{ id: 'desc' }],
    };
    const orderBy = orderByMap[params.sort || 'spent'] || orderByMap.spent;
    const [list, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        select: {
          id: true, nickname: true, avatar: true, phoneTail: true, createdAt: true,
          memberAccount: { include: { level: true } },
        },
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);
    return {
      total,
      page,
      pageSize,
      list: list.map((u: any) => ({
        id: u.id,
        nickname: u.nickname,
        avatar: u.avatar,
        phoneTail: u.phoneTail,
        createdAt: u.createdAt,
        account: u.memberAccount
          ? {
              points: u.memberAccount.points,
              pointsOccupied: u.memberAccount.pointsOccupied,
              growthValue: u.memberAccount.growthValue,
              totalSpent: u.memberAccount.totalSpent,
              level: u.memberAccount.level ? { id: u.memberAccount.level.id, name: u.memberAccount.level.name } : null,
            }
          : null,
      })),
    };
  }

  async memberDetail(userId: number) {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, nickname: true, avatar: true, phoneEncrypted: true, phoneTail: true, createdAt: true },
    });
    if (!u) throw Errors.orderNotFound();
    const acc = await this.prisma.memberAccount.findUnique({ where: { userId }, include: { level: true } });
    const [pointLogs, growthLogs, coupons, tags, recentOrders] = await this.prisma.$transaction([
      this.prisma.pointTransaction.findMany({ where: { userId }, orderBy: { id: 'desc' }, take: 20 }),
      this.prisma.growthTransaction.findMany({ where: { userId }, orderBy: { id: 'desc' }, take: 20 }),
      this.prisma.memberCoupon.findMany({
        where: { userId },
        include: { template: { select: { name: true, type: true, threshold: true, value: true } } },
        orderBy: { id: 'desc' },
        take: 50,
      }),
      this.prisma.memberTagRelation.findMany({ where: { userId }, include: { tag: true } }),
      this.prisma.order.findMany({
        where: { userId, deletedAt: null },
        orderBy: { id: 'desc' },
        take: 10,
        select: { id: true, orderNo: true, totalAmount: true, finalAmount: true, status: true, payTime: true, createdAt: true },
      }),
    ]);
    return {
      user: { ...u, phone: u.phoneEncrypted ? decryptPhone(u.phoneEncrypted) : '' },
      account: acc
        ? {
            points: acc.points,
            pointsOccupied: acc.pointsOccupied,
            growthValue: acc.growthValue,
            totalSpent: acc.totalSpent,
            birthday: acc.birthday,
            level: acc.level ? { id: acc.level.id, name: acc.level.name, discountRate: acc.level.discountRate } : null,
          }
        : null,
      pointLogs, growthLogs, coupons,
      tags: tags.map((t: any) => ({ id: t.tag.id, name: t.tag.name, color: t.tag.color, source: t.source })),
      recentOrders,
    };
  }

  // ── 手动调分 / 发券 / 打标签（全程留痕） ────────────────

  async adjustPoints(operatorId: number, dto: { userId: number; change: number; note?: string }) {
    const change = Math.trunc(Number(dto.change));
    if (!Number.isInteger(change) || change === 0) throw Errors.paramInvalid('积分变动值无效');
    if (!dto.note || !dto.note.trim()) throw Errors.paramInvalid('请填写调整原因（留痕必填）');
    const acc = await this.prisma.memberAccount.findUnique({ where: { userId: dto.userId } });
    if (!acc) throw Errors.paramInvalid('该用户还不是会员');
    if (change < 0 && acc.points + change < 0) throw Errors.paramInvalid('扣减后积分为负，请检查');
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const after = acc.points + change;
      await tx.memberAccount.update({ where: { id: acc.id }, data: { points: after } });
      await tx.pointTransaction.create({
        data: {
          memberId: acc.id, userId: dto.userId,
          changeAmount: change, afterAmount: after,
          reason: 'manual', operatorId,
          note: dto.note!.trim().slice(0, 200),
        },
      });
    });
    return { ok: true };
  }

  async grantCoupon(operatorId: number, dto: { userIds: number[]; templateId: number }) {
    const userIds = [...new Set((dto.userIds || []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0))];
    if (!userIds.length) throw Errors.paramInvalid('请指定发放对象');
    let granted = 0;
    let failed: number[] = [];
    for (const uid of userIds) {
      try {
        await this.prisma.$transaction((tx: any) =>
          this.membership.grantCouponForAdmin(tx, uid, dto.templateId, operatorId),
        );
        granted += 1;
      } catch (e: any) {
        failed.push(uid);
      }
    }
    return { ok: true, granted, failed };
  }

  async setTag(operatorId: number, dto: { userId: number; tagId: number; action: 'add' | 'remove' }) {
    if (dto.action === 'add') {
      await this.prisma.memberTagRelation.upsert({
        where: { userId_tagId: { userId: dto.userId, tagId: dto.tagId } },
        update: {},
        create: { userId: dto.userId, tagId: dto.tagId, source: 'manual' },
      });
    } else {
      await this.prisma.memberTagRelation.deleteMany({ where: { userId: dto.userId, tagId: dto.tagId } });
    }
    return { ok: true };
  }

  async listTags() {
    return this.prisma.memberTag.findMany({ orderBy: { id: 'asc' } });
  }

  async createTag(dto: { name: string; color?: string }) {
    const name = String(dto.name || '').trim();
    if (!name) throw Errors.paramInvalid('标签名不能为空');
    return this.prisma.memberTag.create({ data: { name, color: dto.color || '#1C4F9C' } });
  }

  // ── 等级配置 ──────────────────────────────

  listLevels() {
    return this.prisma.memberLevel.findMany({ orderBy: { threshold: 'asc' }, include: { _count: { select: { accounts: true } } } });
  }

  async upsertLevel(dto: any) {
    const data = {
      name: String(dto.name || '').slice(0, 32),
      threshold: Math.max(0, Math.trunc(Number(dto.threshold) || 0)),
      discountRate: Math.min(100, Math.max(50, Math.trunc(Number(dto.discountRate) || 100))),
      benefits: dto.benefits ?? undefined,
      sortOrder: Math.trunc(Number(dto.sortOrder) || 0),
      isActive: dto.isActive === 0 ? 0 : 1,
    };
    if (!data.name) throw Errors.paramInvalid('等级名不能为空');
    if (dto.id) return this.prisma.memberLevel.update({ where: { id: dto.id }, data });
    return this.prisma.memberLevel.create({ data });
  }

  // ── 券模板 CRUD ──────────────────────────────

  listCouponTemplates() {
    return this.prisma.couponTemplate.findMany({ orderBy: { id: 'desc' } });
  }

  async upsertCouponTemplate(dto: any) {
    const data: any = {
      name: String(dto.name || '').slice(0, 64),
      type: Math.trunc(Number(dto.type) || 1),
      threshold: Math.max(0, Math.trunc(Number(dto.threshold) || 0)),
      value: Math.max(0, Math.trunc(Number(dto.value) || 0)),
      maxDiscount: dto.maxDiscount != null ? Math.trunc(Number(dto.maxDiscount)) : null,
      validType: Math.trunc(Number(dto.validType) || 1),
      validDays: dto.validDays != null ? Math.trunc(Number(dto.validDays)) : null,
      totalLimit: dto.totalLimit != null ? Math.trunc(Number(dto.totalLimit)) : null,
      perLimit: dto.perLimit != null ? Math.trunc(Number(dto.perLimit)) : null,
      scope: dto.scope ?? undefined,
      stackable: dto.stackable === 0 ? 0 : 1,
      isActive: dto.isActive === 0 ? 0 : 1,
    };
    if (!data.name) throw Errors.paramInvalid('券名不能为空');
    if (![1, 2, 3, 4].includes(data.type)) throw Errors.paramInvalid('券类型无效');
    if (data.validType === 1 && dto.validStart) data.validStart = new Date(dto.validStart);
    if (data.validType === 1 && dto.validEnd) data.validEnd = new Date(dto.validEnd);
    if (dto.id) return this.prisma.couponTemplate.update({ where: { id: dto.id }, data });
    return this.prisma.couponTemplate.create({ data });
  }

  // ── 规则（活动）CRUD + 开关 ───────────────────────

  listRules() {
    return this.prisma.membershipRule.findMany({ orderBy: [{ priority: 'asc' }, { id: 'desc' }] });
  }

  async upsertRule(dto: any) {
    // 合同 1：一条规则只属于一期（event 决定 phase；禁止混期动作）
    const QUOTE_EVENTS = ['order.quoting'];
    const QUOTE_ACTIONS = ['applyLevelDiscount', 'applyCoupon', 'redeemPoints', 'applyDiscount'];
    const event = String(dto.event || '');
    if (!event) throw Errors.paramInvalid('触发事件不能为空');
    const phase = QUOTE_EVENTS.includes(event) ? 'quote' : 'fulfill';
    const actions: any[] = Array.isArray(dto.actions) ? dto.actions : [];
    if (phase === 'fulfill') {
      const bad = actions.find((a) => QUOTE_ACTIONS.includes(a?.type));
      if (bad) throw Errors.paramInvalid(`兑现事件不能挂改价动作（${bad.type}），请拆成两条规则`);
    }
    const data: any = {
      name: String(dto.name || '').slice(0, 64),
      event,
      phase,
      conditions: Array.isArray(dto.conditions) ? dto.conditions : [],
      actions,
      priority: Math.trunc(Number(dto.priority) || 100),
      stackable: dto.stackable === 0 ? 0 : 1,
      status: dto.status === 0 ? 0 : 1,
      startAt: dto.startAt ? new Date(dto.startAt) : null,
      endAt: dto.endAt ? new Date(dto.endAt) : null,
      perUserLimit: dto.perUserLimit != null ? Math.trunc(Number(dto.perUserLimit)) : null,
      dailyLimit: dto.dailyLimit != null ? Math.trunc(Number(dto.dailyLimit)) : null,
      totalBudget: dto.totalBudget != null ? Math.trunc(Number(dto.totalBudget)) : null,
    };
    if (!data.name) throw Errors.paramInvalid('活动名不能为空');
    if (dto.id) return this.prisma.membershipRule.update({ where: { id: dto.id }, data });
    return this.prisma.membershipRule.create({ data });
  }

  simulateRule(id: number) {
    return this.membership.simulateRule(id);
  }

  async toggleRule(id: number, status: number) {
    return this.prisma.membershipRule.update({ where: { id }, data: { status: status === 1 ? 1 : 0 } });
  }

  async ruleLogs(ruleId: number, page = 1, pageSize = 20) {
    const [list, total] = await this.prisma.$transaction([
      this.prisma.ruleExecutionLog.findMany({
        where: { ruleId },
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.ruleExecutionLog.count({ where: { ruleId } }),
    ]);
    return { list, total, page, pageSize };
  }

  // ── 看板 ──────────────────────────────

  async dashboard() {
    const memberCount = await this.prisma.memberAccount.count({ where: { status: 1 } });
    const byLevel = await this.prisma.memberAccount.groupBy({ by: ['levelId'], _count: { id: true } });
    const [pointsEarned, pointsSpent] = await this.prisma.$transaction([
      this.prisma.pointTransaction.aggregate({ where: { changeAmount: { gt: 0 } }, _sum: { changeAmount: true } }),
      this.prisma.pointTransaction.aggregate({ where: { changeAmount: { lt: 0 } }, _sum: { changeAmount: true } }),
    ]);
    const [couponsGranted, couponsUsed, rulesOn] = await this.prisma.$transaction([
      this.prisma.memberCoupon.count(),
      this.prisma.memberCoupon.count({ where: { status: 3 } }),
      this.prisma.membershipRule.count({ where: { status: 1 } }),
    ]);
    const levels = await this.prisma.memberLevel.findMany({ orderBy: { threshold: 'asc' } });
    const levelMap = new Map(levels.map((l: any) => [l.id, l.name]));
    return {
      memberCount,
      byLevel: byLevel.map((b: any) => ({ level: levelMap.get(b.levelId) || `等级${b.levelId}`, count: b._count.id })),
      pointsEarned: pointsEarned._sum.changeAmount || 0,
      pointsSpent: Math.abs(pointsSpent._sum.changeAmount || 0),
      couponsGranted,
      couponsUsed,
      rulesOn,
    };
  }
}
