import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { QueueService } from '../../common/queue/queue.service';
import { PaymentService } from '../payment/payment.service';
import { DeliveryService } from '../delivery/delivery.service';
import { MemberService } from '../member/member.service';
import { StockService } from '../stock/stock.service';
import { MEMBER } from '../member/member.constants';
import { genOrderNo, genPickupCode } from '../../common/utils/id';
import { aesDecrypt, maskPhone } from '../../common/utils/crypto';
import { Errors, isAdmin } from '../../common/utils/business';

@Injectable()
export class OrderService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private queue: QueueService,
    private payment: PaymentService,
    private delivery: DeliveryService,
    private member: MemberService,
    private stock: StockService,
  ) {}

  private async isOwnerOrAdmin(userId: number, shopId: number) {
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: shopId } });
    if (!shop) throw Errors.noPermission();
    if (shop.bakerId === userId) return true;
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId } });
    // 非店主非管理员直接拒绝，防止调用方忽略返回值导致越权放行
    if (!isAdmin(user)) throw Errors.noPermission();
    return true;
  }

  private utcDate(dateStr: string): Date {
    const [y, m, d] = String(dateStr).split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }

  private pickupDateStr(pickupDate: Date | string): string {
    if (typeof pickupDate === 'string') return pickupDate.slice(0, 10);
    return pickupDate.toISOString().slice(0, 10);
  }

  private isPreorderProduct(p: any): boolean {
    return p.stock === null || p.stock === undefined;
  }

  private async coffeeCategoryIds(): Promise<Set<number>> {
    const parents = await (this.prisma as any).category.findMany({
      where: { parentId: null, name: '咖啡' },
      select: { id: true },
    });
    const ids = new Set<number>(parents.map((p: any) => p.id));
    if (ids.size) {
      const children = await (this.prisma as any).category.findMany({
        where: { parentId: { in: [...ids] } },
        select: { id: true },
      });
      for (const c of children) ids.add(c.id);
    }
    return ids;
  }

  private async isCoffeeProduct(p: any, coffeeIds?: Set<number>): Promise<boolean> {
    if (p.category === 1) return true;
    if (!p.categoryId) return false;
    const ids = coffeeIds || await this.coffeeCategoryIds();
    return ids.has(p.categoryId);
  }

  private async preorderQtyOf(items: { productId: number; qty: number }[]): Promise<number> {
    let n = 0;
    for (const it of items) {
      const p = await (this.prisma as any).product.findUnique({ where: { id: it.productId }, select: { stock: true } });
      if (p && this.isPreorderProduct(p)) n += it.qty;
    }
    return n;
  }

  private async assertShopBookable(shop: any, dateStr: string) {
    if (!shop || shop.status !== 1) throw Errors.capacityClosed();
    const daily = await (this.prisma as any).shopCapacityDaily.findUnique({
      where: { shopId_date: { shopId: shop.id, date: this.utcDate(dateStr) } },
    });
    if (daily?.closed || daily?.maxCapacity === 0) throw Errors.capacityClosed();
  }

  /** 甜品按天卖：商品的归属小分类若标了 weekday，取餐日必须是同一天 */
  private async assertWeekdaySale(dto: any) {
    const dateStr = dto.pickupDate;
    if (!dateStr) return;
    const [yy, mo, dd] = dateStr.split('-').map(Number);
    const wd = new Date(Date.UTC(yy, mo - 1, dd)).getUTCDay();
    const catIds = [...new Set((dto.items || []).map((it: any) => it?.productId))];
    if (!catIds.length) return;
    const prods = await (this.prisma as any).product.findMany({
      where: { id: { in: catIds } },
      select: { id: true, categoryId: true },
    });
    const catIdSet = [...new Set(prods.map((p: any) => p.categoryId).filter(Boolean))];
    if (!catIdSet.length) return;
    const cats = await (this.prisma as any).category.findMany({
      where: { id: { in: catIdSet } },
      select: { id: true, name: true, weekday: true },
    });
    const weekdayName = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][wd];
    const byId = new Map(cats.map((c: any) => [c.id, c]));
    for (const p of prods) {
      const c = byId.get(p.categoryId) as any;
      if (c && c.weekday != null && c.weekday !== wd) {
        throw Errors.paramInvalid(`「${c.name}甜品」只在${c.name}供应，今天${weekdayName}买不了哦`);
      }
    }
  }

  private async assertCapacityAvailable(shopId: number, date: string, qty: number) {
    if (qty <= 0) return;
    const key = this.redis.capacityKey(shopId, date);
    const cached = await this.redis.get(key);
    if (cached !== null) {
      if (Number(cached) < qty) throw Errors.capacityFull();
      return;
    }
    const day = this.utcDate(date);
    const [rule, daily] = await Promise.all([
      (this.prisma as any).shopCapacityRule.findFirst({
        where: { shopId, type: 1, weekday: day.getUTCDay(), enabled: 1 },
      }),
      (this.prisma as any).shopCapacityDaily.findUnique({
        where: { shopId_date: { shopId, date: day } },
      }),
    ]);
    if (daily?.closed || daily?.maxCapacity === 0) throw Errors.capacityClosed();
    const max = daily?.maxCapacity ?? rule?.maxCapacity ?? 999;
    const used = daily?.usedCount ?? 0;
    if (max - used < qty) throw Errors.capacityFull();
  }

  // Redis 缓存统一存"当日剩余量"（remaining），与 DB usedCount 通过 max-used 换算
  private async ensureCapacity(shopId: number, date: string, qty: number): Promise<{ ok: boolean; remaining: number }> {
    if (qty <= 0) return { ok: true, remaining: 0 };
    const day = this.utcDate(date);
    const daily0 = await (this.prisma as any).shopCapacityDaily.findUnique({
      where: { shopId_date: { shopId, date: day } },
    });
    if (daily0?.closed || daily0?.maxCapacity === 0) return { ok: false, remaining: 0 };

    const key = this.redis.capacityKey(shopId, date);
    // 缓存已存在：直接原子扣减
    const cached = await this.redis.get(key);
    if (cached !== null) return this.consumeCached(key, shopId, date, qty, cached);

    // 缓存冷启动：加分布式锁，防两个并发请求同时读到"缓存未初始化"都按 DB 扣（当天第一单超卖窗口）
    const lockKey = `${key}:lock`;
    const got = await this.redis.raw.set(lockKey, '1', 'EX', 5, 'NX');
    if (got) {
      try {
        const again = await this.redis.get(key);
        if (again !== null) return this.consumeCached(key, shopId, date, qty, again);
        const rule = await (this.prisma as any).shopCapacityRule.findFirst({
          where: { shopId, type: 1, weekday: day.getUTCDay(), enabled: 1 },
        });
        const daily = await (this.prisma as any).shopCapacityDaily.findUnique({
          where: { shopId_date: { shopId, date: day } },
        });
        const max = daily?.maxCapacity ?? rule?.maxCapacity ?? 999;
        const used = daily?.usedCount ?? 0;
        const remaining = Math.max(0, max - used);
        if (remaining < qty) {
          await this.redis.set(key, String(remaining), 60 * 60 * 36);
          return { ok: false, remaining };
        }
        await this.redis.set(key, String(remaining - qty), 60 * 60 * 36);
        await (this.prisma as any).shopCapacityDaily.upsert({
          where: { shopId_date: { shopId, date: day } },
          create: { shopId, date: day, maxCapacity: max, usedCount: qty, closed: 0 },
          update: { usedCount: { increment: qty } },
        });
        return { ok: true, remaining: remaining - qty };
      } finally {
        await this.redis.raw.del(lockKey);
      }
    }
    // 没抢到锁：等另一个请求完成初始化后再读缓存
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const v = await this.redis.get(key);
      if (v !== null) return this.consumeCached(key, shopId, date, qty, v);
    }
    // 等待超时：拒绝下单，绝不假装还能做 999 单
    return { ok: false, remaining: 0 };
  }

  // 缓存已存在时的原子扣减
  private async consumeCached(key: string, shopId: number, date: string, qty: number, cached: string) {
    const remaining = Number(cached) - qty;
    if (remaining < 0) return { ok: false, remaining: Number(cached) };
    const newVal = await this.redis.raw.decrby(key, qty);
    if (newVal < 0) {
      await this.redis.raw.incrby(key, qty);
      return { ok: false, remaining: 0 };
    }
    const day = this.utcDate(date);
    const rule = await (this.prisma as any).shopCapacityRule.findFirst({
      where: { shopId, type: 1, weekday: day.getUTCDay(), enabled: 1 },
    });
    await (this.prisma as any).shopCapacityDaily.upsert({
      where: { shopId_date: { shopId, date: day } },
      create: { shopId, date: day, maxCapacity: rule?.maxCapacity ?? 999, usedCount: qty, closed: 0 },
      update: { usedCount: { increment: qty } },
    });
    return { ok: true, remaining: newVal };
  }

  private async releaseCapacity(shopId: number, date: string, qty: number) {
    if (qty <= 0) return;
    const key = this.redis.capacityKey(shopId, date);
    const exists = await this.redis.get(key);
    if (exists !== null) {
      await this.redis.raw.incrby(key, qty);
    }
    const daily = await (this.prisma as any).shopCapacityDaily.findUnique({
      where: { shopId_date: { shopId, date: this.utcDate(date) } },
    });
    if (daily) {
      await (this.prisma as any).shopCapacityDaily.update({
        where: { id: daily.id },
        data: { usedCount: Math.max(0, daily.usedCount - qty) },
      });
    }
  }

  private async restoreCoupon(order: any) {
    if (!order?.couponId) return;
    await (this.prisma as any).userCoupon.updateMany({
      where: { id: order.couponId, userId: order.userId, status: 2 },
      data: { status: 1, usedAt: null, usedOrderId: null },
    });
  }

  /** 未付款取消：退券、退积分、退库存、退预定类产能。供取消 / 超时 / 关单日共用。 */
  async releaseUnpaidSideEffects(
    order: any,
    items: { productId: number; qty: number }[],
    reason: 'cancel-restore' | 'timeout-restore',
  ) {
    const dateStr = this.pickupDateStr(order.pickupDate);
    const preorderQty = await this.preorderQtyOf(items);
    await this.releaseCapacity(order.shopId, dateStr, preorderQty);
    await this.restoreStock(items, reason, order.id);
    await this.restoreCoupon(order);
    try {
      await this.member.restorePointsOnCancel(order.id);
    } catch {}
  }

  /** 关微信预支付单；已付款则不能本地取消。 */
  async canCancelUnpaid(order: any): Promise<boolean> {
    const r = await this.payment.closeWxOrder(order.orderNo);
    return r !== 'paid';
  }

  /** 已付款后退款：回补预定类产能 + 固定库存。 */
  async restoreAfterPaidRefund(order: any, items: { productId: number; qty: number }[], releaseCap = true) {
    if (releaseCap) {
      await this.releaseCapacity(order.shopId, this.pickupDateStr(order.pickupDate), await this.preorderQtyOf(items));
    }
    await this.restoreStock(items, 'refund-restore', order.id);
  }

  // 将固定库存商品的库存加回（取消/退款时调用），并记库存流水。stock=NULL 的按日产能商品不处理。
  private async restoreStock(items: { productId: number; qty: number }[], reason: 'cancel-restore' | 'refund-restore' | 'timeout-restore', orderId?: number) {
    for (const it of items) {
      await this.stock.restore(it.productId, it.qty, reason, orderId);
    }
  }

  async preview(userId: number, dto: any) {
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    const now = new Date();
    // 未传日期时（堂食/兼容老客户端）默认当天；自取/外卖由小程序传真实所选日期，不再强制改今天
    if (!dto.pickupDate) {
      dto.pickupDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    }
    if (!dto.items || !dto.items.length) throw Errors.paramInvalid('请先选商品');
    await this.assertShopBookable(shop, dto.pickupDate);
    await this.assertWeekdaySale(dto);

    let totalAmount = 0;
    const items: any[] = [];
    // 双轨模型：
    // - 现做类（stock 有值）：下单后 30 分钟起可取，只限当天
    // - 预定类（stock=NULL，按日产能）：受店铺截单时刻约束——截单前订最早次日取，截单后顺延一天
    let hasInstant = false;
    let hasPreorder = false;
    let preorderQty = 0;
    const coffeeIds = await this.coffeeCategoryIds();
    for (const it of dto.items) {
      const p = await (this.prisma as any).product.findUnique({ where: { id: it.productId } });
      if (!p || !p.isActive) throw Errors.productOff();
      if (p.contactOnly === 1) throw Errors.paramInvalid('该商品仅联系定制，请直接联系店主，不支持在线下单');
      if (this.isPreorderProduct(p)) {
        hasPreorder = true;
        preorderQty += it.qty;
      } else hasInstant = true;
      let unitPrice = p.basePrice;
      if (p.specType === 2 && p.specConfig && it.specName) {
        const specs = p.specConfig as any[];
        const spec = specs.find((s) => s.name === it.specName);
        if (spec) unitPrice = spec.price;
      }
      const subtotal = unitPrice * it.qty;
      totalAmount += subtotal;
      items.push({ ...it, product: p, unitPrice, subtotal, _coffee: await this.isCoffeeProduct(p, coffeeIds) });
    }
    await this.assertCapacityAvailable(dto.shopId, dto.pickupDate, preorderQty);
    // 可选：预留时段是否可做（堂食不选时间；自取/外卖若传了时段，校验是否早于最早可做时刻）
    this.assertSlotEligible(shop, dto, { hasInstant, hasPreorder }, new Date());
    let deliveryFee = 0;
    if (dto.deliveryType === 2) {
      // 配送范围校验 + 运费按实际距离计算（店铺配置了范围才校验）
      if (!dto.addressId) throw Errors.paramInvalid('请选择收货地址');
      const addr = await (this.prisma as any).address.findFirst({ where: { id: dto.addressId, userId } });
      if (!addr) throw Errors.paramInvalid('地址无效');
      const calc = await this.delivery.calc({
        shopId: dto.shopId,
        longitude: addr.longitude,
        latitude: addr.latitude,
      });
      deliveryFee = calc.deliveryFee;
      if (shop.minDeliveryAmount && totalAmount < shop.minDeliveryAmount) {
        throw Errors.paramInvalid(`未满起送价 ¥${(shop.minDeliveryAmount / 100).toFixed(0)}`);
      }
    }
    let discountAmount = 0;
    let pointsUsed = 0;
    const usePoints = !!dto.usePoints;

    // 积分兑换与用券互斥
    if (usePoints && dto.couponId) throw Errors.paramInvalid('积分兑换与优惠券不能同时使用');

    if (usePoints) {
      // 仅支持：单杯咖啡、数量 1、自提/堂食（实付 0，不含配送）
      if (dto.deliveryType === 2) throw Errors.paramInvalid('积分换咖啡仅支持到店自提');
      if (!dto.items || dto.items.length !== 1 || Number(dto.items[0].qty) !== 1) {
        throw Errors.paramInvalid('积分兑换请只选 1 杯咖啡');
      }
      const coffee = items[0]?.product;
      if (!coffee || !items[0]._coffee) throw Errors.paramInvalid('只能用积分兑换咖啡');
      const user = await (this.prisma as any).user.findUnique({ where: { id: userId } });
      if (!user || (user.points ?? 0) < MEMBER.REDEEM_POINTS) {
        throw Errors.paramInvalid(`积分不足，需要 ${MEMBER.REDEEM_POINTS} 分`);
      }
      discountAmount = totalAmount + deliveryFee;
      pointsUsed = MEMBER.REDEEM_POINTS;
    } else if (dto.couponId) {
      const now2 = new Date();
      const uc = await (this.prisma as any).userCoupon.findFirst({
        where: { id: dto.couponId, userId, status: 1, validFrom: { lte: now2 }, validTo: { gte: now2 } },
        include: { coupon: true },
      });
      if (!uc) throw Errors.couponExpired();
      const c = uc.coupon;
      if (c.type === 4) {
        // 免单券：整单含运费
        discountAmount = totalAmount + deliveryFee;
      } else if (c.type === 5) {
        // 折扣券：按商品额打折（全场 88 折）
        const rate = Number(c.discountRate ?? 1);
        discountAmount = Math.min(totalAmount, Math.round(totalAmount * (1 - rate)));
      } else if (!c.thresholdCents || totalAmount >= c.thresholdCents) {
        discountAmount = Math.min(c.discountCents, totalAmount);
      }
      if (discountAmount <= 0) throw Errors.paramInvalid('未满该券使用门槛');
    }
    const finalAmount = Math.max(0, totalAmount + deliveryFee - discountAmount);
    return { totalAmount, freightAmount: deliveryFee, discountAmount, finalAmount, pointsUsed };
  }

  async create(userId: number, dto: any) {
    const prev = await this.preview(userId, dto);
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');

    const [y, m, d] = dto.pickupDate.split('-').map(Number);
    // @db.Date 按 UTC 存储：用 UTC 构造，否则 +8 时区会把日期提前一天
    const pickDate = new Date(Date.UTC(y, m - 1, d));
    const orderItems: any[] = [];
    // 已成功扣减库存的商品，中途失败时用于回滚
    const deducted: { productId: number; qty: number }[] = [];
    let reservedQty = 0;
    const reservedDate = dto.pickupDate;
    for (const it of dto.items) {
      const p = await (this.prisma as any).product.findUnique({ where: { id: it.productId } });
      if (!p || !p.isActive) {
        await this.restoreStock(deducted, 'cancel-restore');
        throw Errors.productOff();
      }
      // 单价服务端重算（不信任前端传值）：多规格取规格价，否则基础价
      let unitPrice = p.basePrice;
      if (p.specType === 2 && p.specConfig && it.specName) {
        const spec = (p.specConfig as any[]).find((s) => s.name === it.specName);
        if (spec) unitPrice = spec.price;
      }
      const subtotal = unitPrice * it.qty;
      // 固定库存商品：原子扣减 + 流水，防并发超卖（stock=NULL 表示按日产能，不在此扣减）
      if (p.stock !== null && p.stock !== undefined) {
        const ok = await this.stock.deduct(p.id, it.qty, 'order-deduct');
        if (!ok) {
          await this.restoreStock(deducted, 'cancel-restore');
          throw Errors.stockLow();
        }
        deducted.push({ productId: p.id, qty: it.qty });
      } else {
        reservedQty += it.qty;
      }
      orderItems.push({
        productId: p.id,
        productSnapshot: { name: p.name, subtitle: p.subtitle, mainImages: p.mainImages, basePrice: p.basePrice },
        specName: it.specName,
        customOptions: it.customOptions,
        qty: it.qty,
        unitPrice,
        subtotal,
      });
    }

    const useCoupon = !!dto.couponId && prev.discountAmount > 0 && !prev.pointsUsed;
    const usePoints = (prev.pointsUsed ?? 0) > 0;
    if (reservedQty > 0) {
      const cap = await this.ensureCapacity(dto.shopId, reservedDate, reservedQty);
      if (!cap.ok) {
        await this.restoreStock(deducted, 'cancel-restore');
        throw Errors.capacityFull();
      }
    }
    const undoCapacity = async () => {
      if (reservedQty > 0) await this.releaseCapacity(dto.shopId, reservedDate, reservedQty);
    };
    // 先占用优惠券（状态 1->2），防止同一张券并发重复抵扣；失败则回滚库存与产能
    if (useCoupon) {
      const now = new Date();
      const r = await (this.prisma as any).userCoupon.updateMany({
        where: { id: dto.couponId, userId, status: 1, validFrom: { lte: now }, validTo: { gte: now } },
        data: { status: 2, usedAt: new Date() },
      });
      if (r.count !== 1) {
        await undoCapacity();
        await this.restoreStock(deducted, 'cancel-restore');
        throw Errors.couponUsed();
      }
    }
    // 先原子扣积分，下单失败再退回
    if (usePoints) {
      try {
        await this.member.deductPoints(userId, prev.pointsUsed, MEMBER.POINT_REDEEM, null, '积分换咖啡');
      } catch (e) {
        await undoCapacity();
        await this.restoreStock(deducted, 'cancel-restore');
        if (useCoupon) {
          await (this.prisma as any).userCoupon.updateMany({
            where: { id: dto.couponId, userId, status: 2 },
            data: { status: 1, usedAt: null },
          });
        }
        throw e;
      }
    }

    // 任一后续步骤失败，回滚已占用的优惠券/积分/产能/库存
    const rollback = async () => {
      if (useCoupon) {
        await (this.prisma as any).userCoupon.updateMany({
          where: { id: dto.couponId, userId, status: 2 },
          data: { status: 1, usedAt: null },
        });
      }
      if (usePoints) {
        try {
          await this.member.addPoints(userId, prev.pointsUsed, MEMBER.POINT_REFUND, null, '下单失败返还积分');
        } catch {}
      }
      await undoCapacity();
      await this.restoreStock(deducted, 'cancel-restore');
    };

    let addressSnapshot = null;
    if (dto.deliveryType === 2 && dto.addressId) {
      const addr = await (this.prisma as any).address.findFirst({
        where: { id: dto.addressId, userId },
      });
      if (!addr) {
        await rollback();
        throw Errors.paramInvalid('地址无效');
      }
      addressSnapshot = { ...addr, phone: maskPhone(aesDecrypt(addr.phoneEncrypted)) };
    }

    let order: any;
    try {
      // 订单 + 状态日志 + 优惠券回填在同一事务内：中途崩溃不会出现"库存扣了订单没建成/订单建成没日志"
      order = await (this.prisma as any).$transaction(async (tx: any) => {
        const o = await tx.order.create({
          data: {
            orderNo: genOrderNo(),
            userId,
            shopId: dto.shopId,
            status: 1,
            pickupDate: pickDate,
            pickupTimeStart: dto.pickupTimeStart ? this.toTime(dto.pickupTimeStart) : null,
            pickupTimeEnd: dto.pickupTimeEnd ? this.toTime(dto.pickupTimeEnd) : null,
            deliveryType: dto.deliveryType,
            deliveryFee: prev.freightAmount,
            addressSnapshot,
            receiverName: addressSnapshot?.receiver,
            receiverPhoneEncrypted: addressSnapshot?.phoneEncrypted,
            pickupCode: '',
            couponId: useCoupon ? dto.couponId : null,
            pointsUsed: prev.pointsUsed || 0,
            totalAmount: prev.totalAmount,
            freightAmount: prev.freightAmount,
            discountAmount: prev.discountAmount,
            finalAmount: prev.finalAmount,
            notes: dto.notes,
            items: { create: orderItems },
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        });
        await tx.orderStatusLog.create({
          data: { orderId: o.id, toStatus: 1, operatorType: 2, operatorId: userId, note: 'create' },
        });
        // 回填优惠券的关联订单
        if (useCoupon) {
          await tx.userCoupon.updateMany({
            where: { id: dto.couponId, userId },
            data: { usedOrderId: o.id },
          });
        }
        return o;
      });
    } catch (e) {
      await rollback();
      throw e;
    }

    // 0 元订单（免单券 / 积分兑换）：直接视为已支付并生成取货码
    if (prev.finalAmount === 0) {
      const u = await (this.prisma as any).order.updateMany({
        where: { id: order.id, status: 1 },
        data: { status: 2, payTime: new Date(), paidAmount: 0, payMethod: 0, pickupCode: genPickupCode() },
      });
      if (u.count === 1) {
        await (this.prisma as any).orderStatusLog.create({
          data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 2, operatorId: userId, note: usePoints ? 'points-redeem' : 'free-order' },
        });
        // 回填积分流水上的 orderId
        if (usePoints) {
          await (this.prisma as any).pointLog.updateMany({
            where: { userId, orderId: null, type: MEMBER.POINT_REDEEM, amount: -prev.pointsUsed },
            data: { orderId: order.id },
          });
        }
        try {
          await this.member.onOrderPaid(order.id);
        } catch {}
        this.queue.enqueueNotify({ type: 'order-paid', orderId: order.id });
      }
    } else {
      this.queue.enqueueNotify({ type: 'order-created', orderId: order.id });
    }

    return {
      orderId: order.id,
      orderNo: order.orderNo,
      totalAmount: prev.totalAmount,
      freightAmount: prev.freightAmount,
      discountAmount: prev.discountAmount,
      finalAmount: prev.finalAmount,
      pointsUsed: prev.pointsUsed || 0,
      payParams: null,
    };
  }

  private toTime(s: string): Date {
    const [h, m] = s.split(':').map(Number);
    // mysql TIME 无时区，Prisma 按 UTC 读写，用 UTC 构造避免 +8 偏移
    return new Date(Date.UTC(1970, 0, 1, h, m, 0));
  }

  // 一天内“HH:mm”与分钟数互转（避免 Date/时区坑）
  private static hhmmToMin(s: string): number {
    const [h, m] = (s || '').split(':').map(Number);
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
  }
  private static minToHHmm(min: number): string {
    const h = Math.floor(min / 60);
    const m = Math.round(min % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  // 把 mysql TIME（可能是 Date/ISO/HH:mm）统一成 "HH:mm"；空返回 ''
  private static fmtHHmm(v: any): string {
    if (!v) return '';
    // Prisma 把 TIME 列读成 1970 基准的 Date，其 UTC 时刻即存库时刻，toISOString 更稳
    const s = v instanceof Date ? v.toISOString() : String(v);
    const m = s.match(/(\d{2}):(\d{2})/);
    return m ? `${m[1]}:${m[2]}` : '';
  }

  // 给订单补充取餐时段展示字段 _pickupStart/_pickupEnd（HH:mm），供前端直接展示
  private static decoratePickup(o: any): any {
    if (o && o.pickupTimeStart != null) o._pickupStart = OrderService.fmtHHmm(o.pickupTimeStart);
    if (o && o.pickupTimeEnd != null) o._pickupEnd = OrderService.fmtHHmm(o.pickupTimeEnd);
    return o;
  }

  // 最早可开始的“绝对分钟”（从今天 0 点起算，可跨天到 1440+）。
  // = now + 需提前小时数；若落在当天打烊后，推到下一个营业日开始时刻。
  private earliestAbsMin(now: Date, maxBookHours: number, openMin: number, closeMin: number): number {
    const abs = now.getHours() * 60 + now.getMinutes() + maxBookHours * 60;
    let day = Math.floor(abs / 1440);
    let tod = abs % 1440;
    if (tod > closeMin) {
      // 当天已打烊做不了 → 次日开门再做
      day += 1;
      tod = openMin;
    } else if (tod < openMin) {
      tod = openMin;
    }
    return day * 1440 + tod;
  }

  // 校验自取/外卖所选“取餐/送达时段”是否可做（双轨模型）。
  // - 未传时段（堂食）：不校验
  // - 传了：pickupDate 不能早于今天；时段必须在营业窗口内；且不早于“最早可取时刻”：
  //   · 现做类：下单后 30 分钟（同日内）
  //   · 预定类：截单前订 → 最早次日开门；截单后订 → 后天开门
  //   混单（同时含两类商品）按两者中更晚者算
  private assertSlotEligible(shop: any, dto: any, kinds: { hasInstant: boolean; hasPreorder: boolean }, now: Date) {
    const dateStr = dto.pickupDate ? String(dto.pickupDate) : '';
    if (kinds.hasInstant && dateStr) {
      const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      if (dateStr !== todayStr) throw Errors.paramInvalid('现做商品仅支持当天取餐');
    }
    const start = dto.pickupTimeStart;
    if (!start) return; // 没选时段，跳过时段窗口校验
    if (!dto.pickupDate) throw Errors.paramInvalid('缺少取餐日期');
    // 营业时间可能以 HH:mm 或 ISO 时间串（1970-01-01T10:00:00.000Z）形式出现，统一取 HH:mm
    const openRaw = OrderService.fmtHHmm(shop?.pickupStart) || '10:00';
    const closeRaw = OrderService.fmtHHmm(shop?.pickupEnd) || '20:00';
    const openMin = OrderService.hhmmToMin(openRaw);
    const closeMin = OrderService.hhmmToMin(closeRaw);
    const chosenMin = OrderService.hhmmToMin(start);
    if (chosenMin < openMin || chosenMin > closeMin) {
      throw Errors.paramInvalid('请选择营业时间内的取餐时段');
    }
    const [yy, mo, dd] = dateStr.split('-').map(Number);
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    const chosenDayStart = new Date(yy, mo - 1, dd, 0, 0, 0);
    const dayDiff = Math.round((chosenDayStart.getTime() - todayStart.getTime()) / 86400000);
    if (dayDiff < 0) throw Errors.paramInvalid('取餐日期不能早于今天');
    if (kinds.hasInstant && dayDiff !== 0) {
      throw Errors.paramInvalid('现做商品仅支持当天取餐');
    }
    const chosenAbs = dayDiff * 1440 + chosenMin;

    // 最早可取候选：现做类（当天 now+30min）与预定类（最早次日开门）取更晚者
    let earliest = -1;
    if (kinds.hasInstant) {
      earliest = Math.max(earliest, this.earliestAbsMin(now, 0.5, openMin, closeMin));
    }
    if (kinds.hasPreorder) {
      // 预定类（蛋糕）：营业时间内下单 → 最早次日开门；已打烊（当晚不再接单/备料）→ 最早第三日开门
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const startDay = nowMin < closeMin ? 1 : 2;
      earliest = Math.max(earliest, startDay * 1440 + openMin);
    }
    if (earliest >= 0 && chosenAbs < earliest) {
      const eDay = Math.floor(earliest / 1440);
      const eTod = Math.max(earliest % 1440, openMin);
      const when = eDay === 0 ? '今天' : eDay === 1 ? '明天' : `${eDay} 天后`;
      throw Errors.paramInvalid(`该时段太赶啦，最早 ${when} ${OrderService.minToHHmm(eTod)} 起可取`);
    }
  }

  async list(userId: number, status?: string, page = 1, pageSize = 20) {
    // 分页参数钳制：页码最小 1、每页最多 100，防拖垮数据库
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = { userId, deletedAt: null };
    if (status) {
      // 支持逗号分隔多状态：如 "4,5,6,7" 表示所有待取货状态
      const arr = status.split(',').map((s) => Number(s)).filter((n) => Number.isInteger(n));
      if (arr.length) where.status = { in: arr };
    }
    const [list, total] = await Promise.all([
      (this.prisma as any).order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { items: true, shop: true },
      }),
      (this.prisma as any).order.count({ where }),
    ]);
    return {
      list: list.map((o: any) => OrderService.decoratePickup(o)),
      total,
      page,
      pageSize,
      hasMore: page * pageSize < total,
    };
  }

  async detail(userId: number, id: number) {
    const order = await (this.prisma as any).order.findUnique({
      where: { id },
      include: {
        items: true,
        shop: true,
        statusLogs: { orderBy: { createdAt: 'asc' } },
        progress: { orderBy: { createdAt: 'asc' } },
        refunds: true,
      },
    });
    if (!order) throw Errors.orderNotFound();
    if (order.userId !== userId) {
      await this.isOwnerOrAdmin(userId, order.shopId);
    }
    if (order.addressSnapshot) {
      const snap = order.addressSnapshot as any;
      if (snap.phone) snap.phone = maskPhone(String(snap.phone));
    }
    return OrderService.decoratePickup(order);
  }

  async pay(userId: number, id: number) {
    const order = await (this.prisma as any).order.findUnique({ where: { id } });
    if (!order) throw Errors.orderNotFound();
    if (order.userId !== userId) throw Errors.noPermission();
    if (order.status !== 1) throw Errors.orderStatus();
    if ((order.finalAmount || 0) <= 0) {
      return { orderId: order.id, payParams: null, pickupCodePreview: order.pickupCode || null };
    }
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId } });
    if (!user?.openid) throw Errors.wxApiError();
    const { payParams } = await this.payment.createJsapiOrder(order.id, user.openid);
    return { orderId: order.id, payParams, pickupCodePreview: null };
  }

  async cancel(userId: number, id: number, reason?: string) {
    const order = await (this.prisma as any).order.findUnique({ where: { id } });
    if (!order) throw Errors.orderNotFound();
    if (order.userId !== userId) throw Errors.noPermission();
    // 已付款订单不允许直接取消（会白拿退款），只能走申请退款流程
    if (order.status !== 1) throw Errors.orderStatus();
    if (!(await this.canCancelUnpaid(order))) {
      throw Errors.paramInvalid('订单已支付，请刷新后再看');
    }
    // 原子抢占：只有状态仍为 1 时才能取消，并发双击第二次抢不到，库存/产能只回补一次
    const r = await (this.prisma as any).order.updateMany({
      where: { id: order.id, status: 1 },
      data: { status: 10, cancelledAt: new Date(), notes: reason ? `${order.notes || ''}\n[取消]${reason}` : order.notes },
    });
    if (r.count !== 1) throw Errors.orderStatus();
    const cancelItems = await (this.prisma as any).orderItem.findMany({ where: { orderId: order.id }, select: { productId: true, qty: true } });
    await this.releaseUnpaidSideEffects(order, cancelItems, 'cancel-restore');
    await (this.prisma as any).orderStatusLog.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: 10, operatorType: 2, operatorId: userId, note: reason || 'cancel' },
    });
    return { ok: true };
  }

  async confirmReceipt(userId: number, id: number) {
    const order = await (this.prisma as any).order.findUnique({ where: { id } });
    if (!order || order.userId !== userId) throw Errors.noPermission();
    if (![6, 7].includes(order.status)) throw Errors.orderStatus();
    await (this.prisma as any).$transaction([
      (this.prisma as any).order.update({ where: { id: order.id }, data: { status: 8, completedAt: new Date() } }),
      (this.prisma as any).orderStatusLog.create({ data: { orderId: order.id, fromStatus: order.status, toStatus: 8, operatorType: 2, operatorId: userId } }),
    ]);
    this.queue.enqueueNotify({ type: 'order-completed', orderId: order.id });
    return { ok: true };
  }

  async addProgress(userId: number, id: number, dto: any) {
    const order = await (this.prisma as any).order.findUnique({ where: { id } });
    if (!order) throw Errors.orderNotFound();
    await this.isOwnerOrAdmin(userId, order.shopId);
    if (![2, 3, 4].includes(order.status)) throw Errors.orderStatus();
    const prog = await (this.prisma as any).orderProgress.create({
      data: { orderId: order.id, photoUrl: dto.photoUrl, content: dto.content, stage: dto.stage, likeCount: 0 },
    });
    if (dto.stage === 4 && order.status === 2) {
      await (this.prisma as any).$transaction([
        (this.prisma as any).order.update({ where: { id: order.id }, data: { status: 4 } }),
        (this.prisma as any).orderStatusLog.create({ data: { orderId: order.id, fromStatus: order.status, toStatus: 4, operatorType: 3, operatorId: userId } }),
      ]);
      this.queue.enqueueNotify({ type: 'order-baked', orderId: order.id });
    }
    return { id: prog.id };
  }

  async listProgress(userId: number, id: number) {
    await this.detail(userId, id);
    return (this.prisma as any).orderProgress.findMany({ where: { orderId: id }, orderBy: { createdAt: 'asc' } });
  }

  async applyRefund(userId: number, id: number, dto: any) {
    const order = await (this.prisma as any).order.findUnique({ where: { id } });
    if (!order || order.userId !== userId) throw Errors.noPermission();
    if (order.status === 1) return this.cancel(userId, id, dto.reason);
    if (![2, 3, 4, 5, 6, 7].includes(order.status)) throw Errors.orderStatus();
    // 只允许全额退：部分退会整单作废库存却只退一部分钱
    if (dto.refundAmount != null && dto.refundAmount !== order.finalAmount) {
      throw Errors.paramInvalid('目前仅支持全额退款');
    }
    const refundAmount = order.finalAmount;
    if (!Number.isInteger(refundAmount) || refundAmount < 0) throw Errors.paramInvalid('退款金额不合法');
    // 同一订单已有"申请中"的退款时不允许重复申请，防叠加多笔退款单
    const existing = await (this.prisma as any).orderRefund.findFirst({ where: { orderId: order.id, status: 1 } });
    if (existing) throw Errors.paramInvalid('该订单已有退款申请处理中，请勿重复提交');
    const refund = await (this.prisma as any).orderRefund.create({
      data: {
        orderId: order.id,
        applyUserId: userId,
        reason: dto.reason,
        evidence: dto.evidence,
        refundAmount,
        status: 1,
      },
    });
    this.queue.enqueueNotify({ type: 'refund-applied', orderId: order.id, refundId: refund.id });
    return { refundId: refund.id, status: 1, refundAmount, estimatedArrival: '1-3 个工作日' };
  }

  async agreeRefund(userId: number, id: number, note?: string) {
    const order = await (this.prisma as any).order.findUnique({ where: { id }, include: { refunds: true } });
    if (!order) throw Errors.orderNotFound();
    await this.isOwnerOrAdmin(userId, order.shopId);
    const refund = order.refunds.find((r) => r.status === 1);
    if (!refund) throw Errors.orderStatus();
    // 0 元单（积分兑换）不走微信；有实付才先真调退款，成功后才落库
    if (refund.refundAmount > 0) {
      await this.payment.createRefund(order.id, refund.refundAmount);
    } else {
      try { await this.member.onOrderRefunded(order.id, 0); } catch {}
    }
    // 条件更新：只有仍处于"申请中"的退款单才能被同意，防并发重复同意
    const r = await (this.prisma as any).orderRefund.updateMany({
      where: { id: refund.id, status: 1 },
      data: { status: 4, bakerAgreed: 1, bakerNote: note, refundedAt: new Date() },
    });
    if (r.count !== 1) throw Errors.orderStatus();
    // 条件更新订单状态：与取消/回调互斥，谁先抢到状态谁负责回补，防重复回补库存
    const u = await (this.prisma as any).order.updateMany({
      where: { id: order.id, status: { in: [2, 3, 4, 5, 6, 7] } },
      data: { status: 9 },
    });
    if (u.count !== 1) throw Errors.orderStatus();
    const refundItems = await (this.prisma as any).orderItem.findMany({ where: { orderId: order.id }, select: { productId: true, qty: true } });
    const dateStr = this.pickupDateStr(order.pickupDate);
    if ([2, 3].includes(order.status)) {
      await this.releaseCapacity(order.shopId, dateStr, await this.preorderQtyOf(refundItems));
    }
    await this.restoreStock(refundItems, 'refund-restore', order.id);
    await (this.prisma as any).orderStatusLog.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: 9, operatorType: 3, operatorId: userId, note: 'refund' },
    });
    return { ok: true };
  }

  async rejectRefund(userId: number, id: number, note?: string) {
    const order = await (this.prisma as any).order.findUnique({ where: { id }, include: { refunds: true } });
    if (!order) throw Errors.orderNotFound();
    await this.isOwnerOrAdmin(userId, order.shopId);
    const refund = order.refunds.find((r) => r.status === 1);
    if (!refund) throw Errors.orderStatus();
    await (this.prisma as any).orderRefund.update({
      where: { id: refund.id },
      data: { status: 3, bakerAgreed: 0, bakerNote: note },
    });
    return { ok: true };
  }

  async changeStatus(userId: number, id: number, newStatus: number, note?: string) {
    const order = await (this.prisma as any).order.findUnique({ where: { id } });
    if (!order) throw Errors.orderNotFound();
    await this.isOwnerOrAdmin(userId, order.shopId);
    const allowed: Record<number, number[]> = {
      2: [3],
      3: [4],
      4: [5, 6, 7],
      5: [6],
      6: [8],
      7: [8],
    };
    if (!allowed[order.status] || !allowed[order.status].includes(newStatus)) throw Errors.orderStatus();
    await (this.prisma as any).$transaction([
      (this.prisma as any).order.update({ where: { id: order.id }, data: { status: newStatus, completedAt: newStatus === 8 ? new Date() : undefined } }),
      (this.prisma as any).orderStatusLog.create({
        data: { orderId: order.id, fromStatus: order.status, toStatus: newStatus, operatorType: 3, operatorId: userId, note },
      }),
    ]);
    this.queue.enqueueNotify({ type: 'order-status', orderId: order.id, newStatus });
    if (newStatus === 4) {
      const lastProgress = await (this.prisma as any).orderProgress.findFirst({
        where: { orderId: order.id },
        orderBy: { createdAt: 'desc' },
      });
      this.queue.enqueueNotify({ type: 'order-baked', orderId: order.id, progressContent: lastProgress?.content });
    }
    return { ok: true };
  }

  async markPaidByCallback(orderId: number, tradeNo: string) {
    const order = await (this.prisma as any).order.findUnique({ where: { id: orderId } });
    if (!order || order.status !== 1) return;
    const code = genPickupCode();
    // 条件更新：只有仍为待付款的订单才入账，防并发重复入账/重复回补
    const r = await (this.prisma as any).order.updateMany({
      where: { id: orderId, status: 1 },
      data: {
        status: 2,
        payTime: new Date(),
        payTradeNo: tradeNo,
        paidAmount: order.finalAmount,
        payMethod: 1,
        pickupCode: code,
      },
    });
    if (r.count !== 1) return;
    await (this.prisma as any).orderStatusLog.create({
      data: { orderId, fromStatus: 1, toStatus: 2, operatorType: 1, note: 'wx-callback' },
    });
    await (this.prisma as any).paymentTransaction.upsert({
      where: { tradeNo },
      create: { orderId, userId: order.userId, type: 1, amount: order.finalAmount, tradeNo, status: 2, finishedAt: new Date() },
      update: { status: 2, finishedAt: new Date() },
    });
    try {
      await this.member.onOrderPaid(orderId);
    } catch {}
    this.queue.enqueueNotify({ type: 'order-paid', orderId });
  }
}