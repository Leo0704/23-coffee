// admin 店铺/产品/订单/用户/通知域：从 admin.service.ts 拆出的其余方法。
// 与 admin-stats（登录/统计/台账）一起由 AdminService 门面委托，controller 调用方零改动。

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ProductService } from '../product/product.service';
import { OrderService } from '../order/order.service';
import { ShopService } from '../shop/shop.service';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { serveText, SERVE } from '../../common/utils/serve';
import { genInvitationCode } from '../../common/utils/id';
import { aesEncrypt, hashPhone, maskPhone } from '../../common/utils/crypto';
import { decryptPhone, hhmmOf, minutesOf, parseHHmm } from './admin.helpers';
import { MAX_TABLE_NO } from '../../common/utils/dine';
import { MembershipService } from '../membership/membership.service';
import { MEMBER } from '../membership/membership.constants';
import { Prisma } from '@prisma/client';
import { getLogger } from '../../common/logger/logger';

const logger = getLogger('Admin');

@Injectable()
export class AdminOpsService {
  constructor(
    private prisma: PrismaService,
    private product: ProductService,
    private order: OrderService,
    private shop: ShopService,
    private membership: MembershipService,
  ) {}

  // ---------- 工作台订单列表装饰 ----------
  private decorateAdminOrder(o: any) {
    const { user, ...rest } = o;
    // TIME 列读回为 UTC 基准 Date，用 toISOString 口径（本地串会错 8 小时）
    const fmt = (v: any) => { const m = String(v instanceof Date ? v.toISOString() : (v ?? '')).match(/(\d{2}):(\d{2})/); return m ? `${m[1]}:${m[2]}` : ''; };
    const serveType = Number(o.serveType);
    const tableNo = o.tableNo ? Number(o.tableNo) : null;
    return {
      ...rest,
      serveType,
      tableNo,
      // 堂食单把桌号拼进消费方式：后台列表/详情直接看到「堂食 3 号桌」，不用另开一列
      _serveText: serveType === SERVE.DINE && tableNo ? `${serveText(serveType)} ${tableNo} 号桌` : serveText(serveType),
      _pickupStart: fmt(o.pickupTimeStart),
      _pickupEnd: fmt(o.pickupTimeEnd),
      _member: {
        id: o.userId,
        name: user?.nickname || '',
        phone: decryptPhone(user?.phoneEncrypted),
        staff: Number(user?.role) === 2,
      },
    };
  }

  // ---------- 店铺 ----------
  async getShop() {
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    if (!shop) throw new BizError(ErrorCode.VALIDATION_ERROR, '店铺不存在');
    return {
      ...shop,
      pickupStart: hhmmOf(shop.pickupStart),
      pickupEnd: hhmmOf(shop.pickupEnd),
      qqMapKey: process.env.QQ_MAP_KEY || '',
      qqMapReferer: process.env.QQ_MAP_REFERER || '23coffee',
    };
  }

  async updateShop(userId: number, dto: any) {
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    if (!shop) throw new BizError(ErrorCode.VALIDATION_ERROR, '店铺不存在');
    const data: any = { ...dto };
    if (dto.pickupStart !== undefined) data.pickupStart = parseHHmm(dto.pickupStart, '开门时间');
    if (dto.pickupEnd !== undefined) data.pickupEnd = parseHHmm(dto.pickupEnd, '打烊时间');
    if (data.pickupStart && data.pickupEnd) {
      const a = minutesOf(dto.pickupStart);
      const b = minutesOf(dto.pickupEnd);
      // 不跨天营业：打烊必须晚于开门（如 10:00~20:00），从源头禁止凌晨跨天配置
      if (b <= a) throw new BizError(ErrorCode.VALIDATION_ERROR, '打烊时间必须晚于开门时间');
    }
    // 桌数上限：与桌号校验、小程序码 scene 传参同一个上限（999），避免三处各写一个数
    if (data.tableCount !== undefined) {
      const n = Number(data.tableCount);
      if (!Number.isInteger(n) || n < 0 || n > MAX_TABLE_NO) {
        throw new BizError(ErrorCode.VALIDATION_ERROR, `桌数应为 0-${MAX_TABLE_NO} 的整数（0 = 不启用桌码）`);
      }
    }
    delete data.pickupSlots;
    delete data.qqMapKey;
    delete data.qqMapReferer;
    // 饮品选项：金额一律「分」且不能为负；豆名限 32 字（会打在小票上）
    if (data.largeCupExtra !== undefined) data.largeCupExtra = Math.max(0, Math.round(Number(data.largeCupExtra) || 0));
    for (const k of ['bean1Extra', 'bean2Extra'] as const) {
      if (data[k] !== undefined) data[k] = Math.max(0, Math.round(Number(data[k]) || 0));
    }
    for (const k of ['bean1Name', 'bean2Name'] as const) {
      if (data[k] !== undefined) {
        const v = String(data[k] ?? '').trim().slice(0, 32);
        data[k] = v || null;
      }
    }
    // 只有一个豆名时不构成「二选一」，前端不会显示选择器；这里不报错，店主可以只填一个
    await this.shop.update(userId, shop.id, data);
    return { ok: true };
  }

  // ---------- 产品 ----------
  async listProducts() {
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    if (!shop) return [];
    const list = await this.product.adminList(shop.id);
    if (!list.length) return list;
    // 配方数：product_materials 与 products 无 Prisma 关系声明，无法 include._count，单独 groupBy 再合并
    const rows = await this.prisma.productMaterial.groupBy({
      by: ['productId'],
      _count: { _all: true },
    });
    const countBy = new Map(rows.map((r: any) => [r.productId, r._count._all]));
    return list.map((p: any) => ({ ...p, recipeCount: countBy.get(p.id) || 0 }));
  }

  async getProduct(id: number) {
    return this.product.detail(id);
  }

  async createProduct(userId: number, dto: any) {
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    if (!shop) throw new BizError(ErrorCode.VALIDATION_ERROR, '店铺不存在');
    return this.product.create(userId, { ...dto, shopId: shop.id });
  }

  async updateProduct(userId: number, id: number, dto: any) {
    return this.product.update(userId, id, dto);
  }

  async toggleProduct(userId: number, id: number) {
    return this.product.toggleActive(userId, id);
  }

  async deleteProduct(userId: number, id: number) {
    return this.product.remove(userId, id);
  }

  // ---------- 订单 ----------
  async listOrders(status?: string, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = { deletedAt: null };
    if (status) {
      const arr = status.split(',').map((s) => Number(s)).filter((n) => Number.isInteger(n));
      if (arr.length) where.status = { in: arr };
    }
    const onlyPaid = where.status?.in?.length === 1 && where.status.in[0] === 2;
    const [list, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: onlyPaid
          ? [{ pickupDate: 'asc' }, { pickupTimeStart: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }]
          : { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          items: true,
          shop: true,
          user: { select: { id: true, nickname: true, phoneEncrypted: true, role: true } },
        },
      }),
      this.prisma.order.count({ where }),
    ]);
    return {
      list: list.map((o: any) => this.decorateAdminOrder(o)),
      total,
      page,
      pageSize,
      hasMore: page * pageSize < total,
    };
  }

  async getOrder(id: number) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: true,
        shop: true,
        user: { select: { id: true, nickname: true, phoneEncrypted: true, role: true } },
        statusLogs: { orderBy: { createdAt: 'asc' } },
        orderGroup: { select: { id: true, status: true } },
      },
    });
    if (!order) return null;
    const decorated = this.decorateAdminOrder(order);
    // 组合单：暴露组状态给前端（组 2/10 才可整组登记退款）
    decorated._groupStatus = order.orderGroup?.status;
    // 收银台挂单标记（先打印后收款）：有待付款 + 挂单日志时暴露给前端展示「确认收款」
    decorated._cashHold = order.status === 1 && (order.statusLogs || []).some((l: any) => l.note === 'admin-cash-hold');
    return decorated;
  }

  async changeOrderStatus(userId: number, id: number, newStatus: number, note?: string) {
    return this.order.changeStatus(userId, id, newStatus, note);
  }

  /** 收银台「确认收款」：把挂单（先打印后收款）置为已付款，透传订单服务 */
  async confirmCashCollect(uid: number, id: number) {
    return this.order.confirmCashCollect(uid, id);
  }

  // 管理员替到店顾客下单（现金/扫码已收，只留记录）：
  // - 顾客到店不通过小程序下单，店员在后台建单并标记已收款
  // - 复用下单全部校验（商品上架/库存/时段/关单日），但走 paidByAdmin：
  //   直接置为已付款(payMethod=9 线下收款)，不触发微信支付
  async createCashOrder(uid: number, dto: any) {
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    if (!shop) throw new BizError(ErrorCode.VALIDATION_ERROR, '店铺不存在');
    // 顾客代点单：指定了顾客 → 整单挂顾客名下；没指定 → 挂店主当散客（现金单原逻辑）
    let cashUserId = shop.bakerId || uid; // 默认：现金单挂店主账号下做记录（不影响任何顾客账号）
    let customerId: number | undefined;
    if (dto.customerId) {
      const m = await this.prisma.user.findUnique({ where: { id: Number(dto.customerId) } });
      if (!m || m.deletedAt) throw new BizError(ErrorCode.VALIDATION_ERROR, '该顾客不存在或已注销');
      if (m.role === 2) throw new BizError(ErrorCode.VALIDATION_ERROR, '不能给管理员账号代下单');
      customerId = m.id;
      cashUserId = m.id;
    }
    const ret = await this.order.create(cashUserId, { ...dto, shopId: shop.id }, { paidByAdmin: true, customerId, holdUnpaid: !!dto.holdUnpaid });
    return ret;
  }

  // ---------- 用户与通知 ----------
  // 手动新增顾客档案（到店顾客建档）：无需微信，店主直接建档。
  // 昵称必填；手机号可选——填了就作为顾客主身份绑上（尾号可检索、可撞号提示）。
  async createUser(uid: number, dto: any) {
    const nickname = String(dto?.nickname || '').trim();
    if (!nickname) throw new BizError(ErrorCode.VALIDATION_ERROR, '请填会员昵称');
    if (nickname.length > 64) throw new BizError(ErrorCode.VALIDATION_ERROR, '昵称过长');
    let phoneEncrypted: string | null = null;
    let phoneHash: string | null = null;
    let phoneTail: string | null = null;
    const phone = String(dto?.phone || '').trim();
    if (!phone) {
      // 手动建档必须留手机号：手机号=会员主身份，不留号日后顾客自己微信登录会变“分身”（找不到原号）
      throw new BizError(ErrorCode.VALIDATION_ERROR, '请填写顾客手机号（会员主身份，日后他微信登录绑同号会自动认回）');
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) throw new BizError(ErrorCode.VALIDATION_ERROR, '手机号格式不正确');
    const dup = await this.prisma.user.findFirst({ where: { phoneHash: hashPhone(phone), deletedAt: null } });
    if (dup) throw new BizError(ErrorCode.VALIDATION_ERROR, '该手机号已是会员（尾号 ****' + phone.slice(-4) + '），请直接搜索选择，不要重复建档');
    phoneEncrypted = aesEncrypt(phone);
    phoneHash = hashPhone(phone);
    phoneTail = phone.slice(-4);
    // 虚拟 openid（人工建档，不与真实微信冲突）：manual_ + 时间戳 + 随机
    const openid = `manual_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
    const user = await this.prisma.user.create({
      data: {
        openid,
        role: 1,
        nickname,
        invitationCode: genInvitationCode(),
        status: 1,
        phoneEncrypted,
        phoneHash,
        phoneTail,
      },
    });
    return { id: user.id, nickname: user.nickname, phoneTail: user.phoneTail };
  }

  async listUsers(keyword?: string, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = { deletedAt: null, role: 1 };
    const kw = (keyword || '').trim();
    if (kw) {
      // 4 位纯数字 → 按手机尾号检索（收银台按顾客报的尾号找人，手机号=会员主身份）
      if (/^\d{4}$/.test(kw)) {
        where.phoneTail = kw;
      } else if (/^\d{5,11}$/.test(kw)) {
        where.phoneTail = kw.slice(-4);
      } else {
        where.OR = [
          { nickname: { contains: kw } },
          { invitationCode: kw },
        ];
      }
    }
    const [list, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, nickname: true, avatar: true, role: true,
          lastLoginAt: true, createdAt: true, phoneTail: true,
          phoneEncrypted: true, memberLevel: true,
          _count: { select: { orders: true } },
        },
      }),
      this.prisma.user.count({ where }),
    ]);
    return {
      list: list.map((u: any) => {
        const { phoneEncrypted, phoneHash, ...rest } = u;
        // 列表脱敏（收银台按尾号找人足够），详情页才返回明文（见 getUserDetail）
        return { ...rest, phone: phoneEncrypted ? maskPhone(decryptPhone(phoneEncrypted) || '') : null };
      }),
      total, page, pageSize, hasMore: page * pageSize < total,
    };
  }

  async getUserDetail(id: number) {
    const user = await this.prisma.user.findUnique({
      where: { id, deletedAt: null },
    });
    if (!user) throw new BizError(ErrorCode.VALIDATION_ERROR, '用户不存在');
    const paid = await this.prisma.order.aggregate({
      where: { userId: id, deletedAt: null, payTime: { not: null } },
      _sum: { paidAmount: true },
    });
    const [orderCount, addressCount] = await Promise.all([
      this.prisma.order.count({ where: { userId: id, deletedAt: null } }),
      this.prisma.address.count({ where: { userId: id } }),
    ]);
    // 后台要看明文手机号才能办事；密文/哈希/微信凭证仍不回传
    const phone = decryptPhone(user.phoneEncrypted);
    const safeUser: any = { ...user };
    delete safeUser.openid;
    delete safeUser.unionid;
    delete safeUser.phoneEncrypted;
    delete safeUser.phoneHash;
    return {
      ...safeUser,
      phone,
      paidAmountTotal: paid._sum.paidAmount || 0,
      orderCount,
      addressCount,
    };
  }

  async getUserOrders(userId: number, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = { userId, deletedAt: null };
    const [list, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { items: true },
      }),
      this.prisma.order.count({ where }),
    ]);
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
  }

  // 推送站内通知：userIds 为空则发给全部用户
  async pushNotification(dto: { userIds?: number[]; title: string; content?: string; type?: number; link?: string }) {
    const title = (dto.title || '').trim();
    if (!title) throw new BizError(ErrorCode.VALIDATION_ERROR, '通知标题不能为空');
    let ids = (dto.userIds || []).filter((n) => Number.isInteger(n) && n > 0);
    if (ids.length === 0) {
      const users = await this.prisma.user.findMany({
        where: { deletedAt: null },
        select: { id: true },
      });
      ids = users.map((u: any) => u.id);
    }
    if (ids.length === 0) return { ok: true, pushed: 0 };
    const type = dto.type ?? 4;
    await this.prisma.notification.createMany({
      data: ids.map((userId: number) => ({
        userId,
        type,
        title,
        content: dto.content ?? null,
        link: dto.link ?? null,
      })),
    });
    return { ok: true, pushed: ids.length };
  }

  /** 撤销余额支付单：余额秒退回用户（不碰现金台账）+ 状态门门闩 + 回补库存/耗材 + 回滚会员权益。
   *  顾客用余额付的单要退款时走这里——钱从来没进过店里的现金，登记线下退款会虚增台账。 */
  async voidBalanceOrder(uid: number, id: number) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { items: { select: { productId: true, qty: true } } },
    });
    if (!order) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    if (order.payMethod !== 2) throw new BizError(ErrorCode.VALIDATION_ERROR, '只能撤销余额支付单');
    if (order.status !== 2) throw new BizError(ErrorCode.VALIDATION_ERROR, '只能撤销已付款、尚未完成的余额单');
    const refund = order.paidAmount ?? order.finalAmount ?? 0;
    // 事务：撤销(状态门闩) + 退余额 + 状态日志 原子提交，杜绝「单已取消但余额没退」
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const u = await tx.order.updateMany({
        where: { id: order.id, status: 2 },
        data: { status: 10, cancelledAt: new Date() },
      });
      if (u.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID); // 并发重复撤销：抢不到就整体回滚
      if (refund > 0) {
        await this.membership.addBalance(order.userId, refund, MEMBER.BALANCE_REFUND, {
          orderId: order.id, operatorId: uid, remark: '撤销余额单退款',
        }, tx);
      }
      await tx.orderStatusLog.create({
        data: { orderId: order.id, fromStatus: 2, toStatus: 10, operatorType: 3, operatorId: uid, note: 'admin-balance-void' },
      });
    });
    // 事务外 best-effort：回补库存/耗材 + 回滚会员权益（各自幂等，失败记日志不阻断）
    const items = (order.items || []).map((it: any) => ({ productId: it.productId, qty: it.qty }));
    try {
      await this.order.restoreAfterPaidRefund(order, items);
    } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'void-balance-order restore');
    }
    // 回滚会员权益（返分/抽奖次数收回 + 本单券退还）：与人工退款同一套回滚
    try { await this.membership.onOrderRefunded(order.id, refund); } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'void-balance-order member-refund');
    }
    return { ok: true, refunded: refund };
  }
}
