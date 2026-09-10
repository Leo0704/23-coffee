import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';
import { genOrderNo, genPickupCode } from '../../common/utils/id';
import { MembershipService } from './membership.service';
import { MaterialService } from '../material/material.service';
import { getLogger } from '../../common/logger/logger';

const logger = getLogger('Redeem');

@Injectable()
export class RedeemService {
  constructor(
    private prisma: PrismaService,
    private member: MembershipService,
    private material: MaterialService,
  ) {}

  // —— 商城条目（小程序端只查启用）——
  async listItems(onlyActive = false) {
    const where: any = {};
    if (onlyActive) where.isActive = 1;
    const items = await this.prisma.redeemItem.findMany({ where, orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }] });
    if (!items.length) return [];
    const pids = [...new Set(items.map((i: any) => i.productId))];
    const prods: any[] = await this.prisma.product.findMany({
      where: { id: { in: pids } },
      select: {
        id: true, name: true, mainImages: true, basePrice: true, isActive: true, shopId: true, contactOnly: true,
        categoryRel: { select: { preorder: true, weekday: true } },
      },
    });
    const prodById = new Map<number, any>(prods.map((p: any) => [p.id, p]));
    const todayWd = new Date().getDay();
    return items
      .filter((it: any) => {
        const p = prodById.get(it.productId);
        // 小程序端只展示“当下能兑”的：商品在售、非定制/预约、甜品当天在售
        if (!onlyActive) return true;
        if (!p || p.isActive !== 1 || p.contactOnly === 1) return false;
        if (p.categoryRel?.preorder === 1) return false;
        if (p.categoryRel?.weekday != null && Number(p.categoryRel.weekday) !== todayWd) return false;
        return true;
      })
      .map((it: any) => {
        const p = prodById.get(it.productId);
        return {
          id: it.id,
          productId: it.productId,
          specName: it.specName,
          pointsCost: it.pointsCost,
          sortOrder: it.sortOrder,
          isActive: it.isActive,
          productName: p?.name || '(商品已删除)',
          image: Array.isArray(p?.mainImages) ? (p?.mainImages[0] || '') : '',
          productActive: p ? p.isActive === 1 : false,
        };
      });
  }

  // —— 兑换（小程序）：校验 → 建 0 元兑换单 + 扣积分 + 出码，全事务 ——
  async redeem(userId: number, itemId: number) {
    const item = await this.prisma.redeemItem.findUnique({ where: { id: itemId } });
    if (!item || item.isActive !== 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '该兑换品已下架');
    const p = await this.prisma.product.findUnique({
      where: { id: item.productId },
      include: { categoryRel: { select: { id: true, parentId: true, preorder: true, weekday: true } } },
    });
    if (!p || p.isActive !== 1) throw new BizError(ErrorCode.PRODUCT_INACTIVE);
    if (p.contactOnly === 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '该商品为定制款，不支持积分兑换');
    if (p.categoryRel?.preorder === 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '需预约的商品不支持积分兑换（积分兑换到店即取）');
    // 甜品按星期卖：兑换只当天在售的，非当天拒（避免兑了今天取不到的甜品）
    if (p.categoryRel?.weekday != null) {
      const wd = new Date().getDay();
      if (Number(p.categoryRel.weekday) !== wd) throw new BizError(ErrorCode.VALIDATION_ERROR, '该甜品今天不供应，积分兑换限当天在售款');
    }
    // 营业校验：与普通下单同口径——店铺歇业/打烊时段直接拒兑（避免打烊后兑到当天取不到的码）
    const shop = await this.prisma.shop.findUnique({ where: { id: p.shopId } });
    if (!shop || shop.status !== 1) throw new BizError(ErrorCode.SHOP_OUT_OF_SERVICE);
    // Prisma 把 MySQL TIME 列读成 1970 基准 Date（其 UTC 时刻 = 存库钟点），
    // 必须用 UTC 域取钟点，与订单侧 fmtHHmm 同口径；getHours 会按进程时区偏移导致营业判断错位
    const toHHmm = (d: any): string => (d ? `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}` : '');
    const hhmmToMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
    const openRaw = toHHmm(shop.pickupStart) || '10:00';
    const closeRaw = toHHmm(shop.pickupEnd) || '20:00';
    const openMin = hhmmToMin(openRaw);
    const closeMin = hhmmToMin(closeRaw);
    const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
    // 不跨天营业：营业中 = 当前时刻落在 [开门, 打烊) 内
    const openNow = nowMin >= openMin && nowMin < closeMin;
    if (!openNow) throw new BizError(ErrorCode.VALIDATION_ERROR, '现在已打烊，明天开门后再来兑换');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BizError(ErrorCode.MEMBER_NOT_FOUND);
    if (!user.phoneEncrypted) throw new BizError(ErrorCode.PHONE_VERIFICATION_FAILED); // 积分兑换同下单：须绑手机号
    if ((user.points ?? 0) < item.pointsCost) throw new BizError(ErrorCode.POINTS_INSUFFICIENT);

    const today = new Date();
    const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const [yy, mo, dd] = dateStr.split('-').map(Number);
    const pickDate = new Date(Date.UTC(yy, mo - 1, dd));
    // 店铺紧急关单（ShopCapacityDaily.closed）同样拦兑换：否则关单当天仍能兑出到店扑空的码
    const capDaily = await this.prisma.shopCapacityDaily.findUnique({
      where: { shopId_date: { shopId: p.shopId, date: pickDate } },
    });
    if (capDaily?.closed === 1) throw new BizError(ErrorCode.CAPACITY_CLOSED);

    // 单价（若商品有规格但条目选了规格，用规格价仅用于快照；兑换单 0 元）
    let unitPrice = p.basePrice;
    if (item.specName && p.specType === 2 && p.specConfig) {
      const spec = (p.specConfig as any[]).find((s: any) => s.name === item.specName);
      if (spec) unitPrice = spec.price;
    }

    let order: any;
    try {
      order = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const o = await tx.order.create({
          data: {
            orderNo: genOrderNo(),
            userId,
            shopId: p.shopId,
            status: 2, // 积分兑换即兑即出码：直接已付款待取
            pickupDate: pickDate,
            pickupTimeStart: null,
            pickupTimeEnd: null,
            deliveryType: 1,
            serveType: 2,
            deliveryFee: 0,
            pickupCode: genPickupCode(),
            redeemItemId: item.id,
            // 兑换即兑即出，非“支付”：直接置位避免 retryMemberBenefits 定时任务把它当待发权益单捞起送抽奖次数
            memberSettled: 1,
            lotteryGranted: 1,
            pointsUsed: item.pointsCost,
            totalAmount: 0,
            freightAmount: 0,
            discountAmount: 0,
            finalAmount: 0,
            paidAmount: 0,
            payMethod: 0,
            payTime: new Date(),
            notes: item.specName ? `积分兑换 ${p.name}(${item.specName})` : `积分兑换 ${p.name}`,
            items: {
              create: [{
                productId: p.id,
                productSnapshot: { name: p.name, mainImages: p.mainImages, basePrice: p.basePrice },
                specName: item.specName,
                qty: 1,
                unitPrice: 0,
                subtotal: 0,
              }],
            },
          },
        });
        await tx.orderStatusLog.create({
          data: { orderId: o.id, toStatus: 2, operatorType: 2, operatorId: userId, note: 'redeem' },
        });
        // 记库存商品：兑换也扣库存（与普通下单一致，防积分兑换绕过库存无限兑）；现做/无库存商品跳过
        if (p.stock !== null && p.stock !== undefined) {
          const upd = await tx.product.updateMany({
            where: { id: p.id, stock: { gte: 1 } },
            data: { stock: { decrement: 1 } },
          });
          if (upd.count !== 1) throw new BizError(ErrorCode.STOCK_INSUFFICIENT);
          const afterP = await tx.product.findUnique({ where: { id: p.id }, select: { stock: true } });
          await tx.stockLog.create({
            data: { productId: p.id, changeAmount: -1, afterAmount: afterP?.stock ?? 0, reason: 'order-deduct', orderId: o.id },
          });
        }
        // 原子扣积分 + 流水（事务内）
        const r = await tx.user.updateMany({
          where: { id: userId, points: { gte: item.pointsCost } },
          data: { points: { decrement: item.pointsCost } },
        });
        if (r.count !== 1) throw new BizError(ErrorCode.POINTS_INSUFFICIENT);
        await tx.pointLog.create({
          data: { userId, amount: -item.pointsCost, type: 3, orderId: o.id, remark: `积分商城兑换 ${p.name}` },
        });
        return o;
      });
    } catch (e) {
      throw e; // 事务失败整体回滚（含订单/积分）
    }
    // 事务外：扣料（兑换的饮品照常耗料；幂等失败不阻断）
    try {
      await this.material.deductForOrder(order.id);
    } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'redeem deduct material');
    }
    return {
      orderId: order.id,
      orderNo: order.orderNo,
      pickupCode: order.pickupCode,
      pointsUsed: item.pointsCost,
      pointsLeft: Math.max(0, (user.points ?? 0) - item.pointsCost),
      productName: p.name,
      specName: item.specName,
    };
  }

  // 我的兑换记录（即订单里 redeemItemId 非空的单，供兑换页"我的兑换"）
  async myRedeems(userId: number, page = 1, pageSize = 20) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 50);
    const where = { userId, redeemItemId: { not: null }, deletedAt: null };
    const [list, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { items: { select: { productSnapshot: true, specName: true } } },
      }),
      this.prisma.order.count({ where }),
    ]);
    return {
      list: list.map((o: any) => ({
        id: o.id,
        orderNo: o.orderNo,
        status: o.status,
        pickupCode: o.pickupCode,
        pointsUsed: o.pointsUsed,
        createdAt: o.createdAt,
        name: o.items?.[0]?.productSnapshot?.name || '',
        specName: o.items?.[0]?.specName || null,
      })),
      total, page, pageSize, hasMore: page * pageSize < total,
    };
  }
}
