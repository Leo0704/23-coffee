import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { QueueService } from '../../common/queue/queue.service';
import { PaymentService } from '../payment/payment.service';
import { DeliveryService } from '../delivery/delivery.service';
import { genOrderNo, genPickupCode } from '../../common/utils/id';
import { aesDecrypt, hashPhone, maskPhone, aesEncrypt } from '../../common/utils/crypto';
import { Errors, isAdmin } from '../../common/utils/business';

@Injectable()
export class OrderService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private queue: QueueService,
    private payment: PaymentService,
    private delivery: DeliveryService,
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

  // Redis 缓存统一存"当日剩余量"（remaining），与 DB usedCount 通过 max-used 换算
  private async ensureCapacity(shopId: number, date: string, qty: number): Promise<{ ok: boolean; remaining: number }> {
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
          where: { shopId, type: 1, weekday: new Date(date).getDay(), enabled: 1 },
        });
        const daily = await (this.prisma as any).shopCapacityDaily.findUnique({
          where: { shopId_date: { shopId, date: new Date(date) } },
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
          where: { shopId_date: { shopId, date: new Date(date) } },
          create: { shopId, date: new Date(date), maxCapacity: max, usedCount: qty, closed: 0 },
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
    // 等待超时（极端情况）：返回满量，避免锁异常导致下单失败
    return { ok: true, remaining: 999 };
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
    await (this.prisma as any).shopCapacityDaily.upsert({
      where: { shopId_date: { shopId, date: new Date(date) } },
      create: { shopId, date: new Date(date), maxCapacity: 0, usedCount: qty, closed: 0 },
      update: { usedCount: { increment: qty } },
    });
    return { ok: true, remaining: newVal };
  }

  private async releaseCapacity(shopId: number, date: string, qty: number) {
    const key = this.redis.capacityKey(shopId, date);
    const exists = await this.redis.get(key);
    if (exists !== null) {
      await this.redis.raw.incrby(key, qty);
    }
    const daily = await (this.prisma as any).shopCapacityDaily.findUnique({
      where: { shopId_date: { shopId, date: new Date(date) } },
    });
    if (daily) {
      await (this.prisma as any).shopCapacityDaily.update({
        where: { id: daily.id },
        data: { usedCount: Math.max(0, daily.usedCount - qty) },
      });
    }
  }

  // 将固定库存商品的库存加回（取消/退款时调用）。stock=NULL 的按日产能商品不处理。
  private async restoreStock(items: { productId: number; qty: number }[]) {
    for (const it of items) {
      await (this.prisma as any).product.updateMany({
        where: { id: it.productId, stock: { not: null } },
        data: { stock: { increment: it.qty } },
      });
    }
  }

  async preview(userId: number, dto: any) {
    // 校验取货日期：格式必须 yyyy-M-d，且是真实存在的日期（防 2025-13-45 被 JS 自动进位、乱字符产生 NaN）
    if (
      typeof dto.pickupDate !== 'string' ||
      !/^\d{4}-\d{1,2}-\d{1,2}$/.test(dto.pickupDate)
    ) throw Errors.paramInvalid('取货日期格式不正确');
    const [y, m, d] = dto.pickupDate.split('-').map(Number);
    if (!y || !m || !d || m < 1 || m > 12 || d < 1 || d > 31) throw Errors.paramInvalid('取货日期格式不正确');
    const pickTime = new Date(y, m - 1, d);
    if (pickTime.getFullYear() !== y || pickTime.getMonth() !== m - 1 || pickTime.getDate() !== d) {
      throw Errors.paramInvalid('取货日期不存在');
    }
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    const minHours = shop.minBookHours;
    const diffH = (pickTime.getTime() - Date.now()) / 3600000;
    if (diffH < minHours) throw Errors.bookTooShort(minHours);

    let totalAmount = 0;
    const items: any[] = [];
    for (const it of dto.items) {
      const p = await (this.prisma as any).product.findUnique({ where: { id: it.productId } });
      if (!p || !p.isActive) throw Errors.productOff();
      let unitPrice = p.basePrice;
      if (p.specType === 2 && p.specConfig && it.specName) {
        const specs = p.specConfig as any[];
        const spec = specs.find((s) => s.name === it.specName);
        if (spec) unitPrice = spec.price;
      }
      const subtotal = unitPrice * it.qty;
      totalAmount += subtotal;
      items.push({ ...it, product: p, unitPrice, subtotal });
    }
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
    }
    let discountAmount = 0;
    if (dto.couponId) {
      const now = new Date();
      const uc = await (this.prisma as any).userCoupon.findFirst({
        where: { id: dto.couponId, userId, status: 1, validFrom: { lte: now }, validTo: { gte: now } },
        include: { coupon: true },
      });
      // 免单券（type=4）整单免单含运费；无门槛券直接抵；满减券需达到门槛。抵扣不超过商品总额
      if (uc && (uc.coupon.type === 4 || !uc.coupon.thresholdCents || totalAmount >= uc.coupon.thresholdCents)) {
        discountAmount = uc.coupon.type === 4 ? totalAmount + deliveryFee : Math.min(uc.coupon.discountCents, totalAmount);
      }
    }
    const finalAmount = Math.max(0, totalAmount + deliveryFee - discountAmount);
    return { totalAmount, freightAmount: deliveryFee, discountAmount, finalAmount };
  }

  async create(userId: number, dto: any) {
    const prev = await this.preview(userId, dto);
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');

    const [y, m, d] = dto.pickupDate.split('-').map(Number);
    const pickDate = new Date(y, m - 1, d);
    const orderItems: any[] = [];
    let totalQty = 0;
    // 已成功扣减库存的商品，中途失败时用于回滚
    const deducted: { productId: number; qty: number }[] = [];
    for (const it of dto.items) {
      const p = await (this.prisma as any).product.findUnique({ where: { id: it.productId } });
      if (!p || !p.isActive) {
        await this.restoreStock(deducted);
        throw Errors.productOff();
      }
      // 单价服务端重算（不信任前端传值）：多规格取规格价，否则基础价
      let unitPrice = p.basePrice;
      if (p.specType === 2 && p.specConfig && it.specName) {
        const spec = (p.specConfig as any[]).find((s) => s.name === it.specName);
        if (spec) unitPrice = spec.price;
      }
      const subtotal = unitPrice * it.qty;
      // 固定库存商品：原子扣减，防并发超卖（stock=NULL 表示按日产能，不在此扣减）
      if (p.stock !== null && p.stock !== undefined) {
        const r = await (this.prisma as any).product.updateMany({
          where: { id: p.id, stock: { gte: it.qty } },
          data: { stock: { decrement: it.qty } },
        });
        if (r.count !== 1) {
          await this.restoreStock(deducted);
          throw Errors.stockLow();
        }
        deducted.push({ productId: p.id, qty: it.qty });
      }
      totalQty += it.qty;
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

    const cap = await this.ensureCapacity(dto.shopId, dto.pickupDate, totalQty);
    if (!cap.ok) {
      await this.restoreStock(deducted);
      throw Errors.capacityFull();
    }

    const useCoupon = !!dto.couponId && prev.discountAmount > 0;
    // 先占用优惠券（状态 1->2），防止同一张券并发重复抵扣；失败则回滚库存与产能
    if (useCoupon) {
      const now = new Date();
      const r = await (this.prisma as any).userCoupon.updateMany({
        where: { id: dto.couponId, userId, status: 1, validFrom: { lte: now }, validTo: { gte: now } },
        data: { status: 2, usedAt: new Date() },
      });
      if (r.count !== 1) {
        await this.releaseCapacity(dto.shopId, dto.pickupDate, totalQty);
        await this.restoreStock(deducted);
        throw Errors.couponUsed();
      }
    }

    // 任一后续步骤失败，回滚已占用的优惠券/产能/库存
    const rollback = async () => {
      if (useCoupon) {
        await (this.prisma as any).userCoupon.updateMany({
          where: { id: dto.couponId, userId, status: 2 },
          data: { status: 1, usedAt: null },
        });
      }
      await this.releaseCapacity(dto.shopId, dto.pickupDate, totalQty);
      await this.restoreStock(deducted);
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

    const giftEnc = dto.giftToPhone ? aesEncrypt(dto.giftToPhone) : null;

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
            couponId: dto.couponId || null,
            totalAmount: prev.totalAmount,
            freightAmount: prev.freightAmount,
            discountAmount: prev.discountAmount,
            finalAmount: prev.finalAmount,
            isGift: dto.isGift ? 1 : 0,
            giftToPhoneEncrypted: giftEnc,
            giftMessage: dto.giftMessage,
            giftFont: dto.giftFont,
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

    // 0 元订单（免单券全额抵扣）：直接视为已支付并生成取货码，避免产生永远付不了的 0 元订单
    if (prev.finalAmount === 0) {
      const u = await (this.prisma as any).order.updateMany({
        where: { id: order.id, status: 1 },
        data: { status: 2, payTime: new Date(), paidAmount: 0, payMethod: 0, pickupCode: genPickupCode() },
      });
      if (u.count === 1) {
        await (this.prisma as any).orderStatusLog.create({
          data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 2, operatorId: userId, note: 'free-order' },
        });
        // 与微信支付回调一致：支付成功送 1 次抽奖机会
        await (this.prisma as any).user.updateMany({ where: { id: userId }, data: { lotteryChances: { increment: 1 } } });
        this.queue.enqueueNotify({ type: 'order-paid', orderId: order.id });
      }
    }

    this.queue.enqueueNotify({ type: 'order-created', orderId: order.id });

    return {
      orderId: order.id,
      orderNo: order.orderNo,
      totalAmount: prev.totalAmount,
      freightAmount: prev.freightAmount,
      discountAmount: prev.discountAmount,
      finalAmount: prev.finalAmount,
      payParams: null,
    };
  }

  private toTime(s: string): Date {
    const [h, m] = s.split(':').map(Number);
    return new Date(1970, 0, 1, h, m, 0);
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
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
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
        review: true,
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
    return order;
  }

  async pay(userId: number, id: number) {
    const order = await (this.prisma as any).order.findUnique({ where: { id } });
    if (!order) throw Errors.orderNotFound();
    if (order.userId !== userId) throw Errors.noPermission();
    if (order.status !== 1) throw Errors.orderStatus();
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
    // 原子抢占：只有状态仍为 1 时才能取消，并发双击第二次抢不到，库存/产能只回补一次
    const r = await (this.prisma as any).order.updateMany({
      where: { id: order.id, status: 1 },
      data: { status: 10, cancelledAt: new Date(), notes: reason ? `${order.notes || ''}\n[取消]${reason}` : order.notes },
    });
    if (r.count !== 1) throw Errors.orderStatus();
    const totalQty = await (this.prisma as any).orderItem.aggregate({ where: { orderId: order.id }, _sum: { qty: true } });
    const dateStr = order.pickupDate.toISOString().slice(0, 10);
    await this.releaseCapacity(order.shopId, dateStr, totalQty._sum.qty || 0);
    // 回补固定库存（下单时已扣减）
    const cancelItems = await (this.prisma as any).orderItem.findMany({ where: { orderId: order.id }, select: { productId: true, qty: true } });
    await this.restoreStock(cancelItems);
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

  async review(userId: number, id: number, dto: any) {
    const order = await (this.prisma as any).order.findUnique({ where: { id } });
    if (!order || order.userId !== userId) throw Errors.noPermission();
    if (order.status !== 8) throw Errors.orderStatus();
    const review = await (this.prisma as any).review.create({
      data: {
        orderId: order.id,
        userId,
        shopId: order.shopId,
        rating: dto.rating,
        content: dto.content,
        images: dto.images,
        status: 1,
      },
    });
    await this.recalcShopRating(order.shopId);
    return { id: review.id };
  }

  async replyReview(userId: number, id: number, reply: string) {
    const order = await (this.prisma as any).order.findUnique({ where: { id } });
    if (!order) throw Errors.orderNotFound();
    await this.isOwnerOrAdmin(userId, order.shopId);
    await (this.prisma as any).review.update({ where: { orderId: order.id }, data: { bakerReply: reply, repliedAt: new Date() } });
    return { ok: true };
  }

  private async recalcShopRating(shopId: number) {
    const agg = await (this.prisma as any).review.aggregate({ where: { shopId, status: 1 }, _avg: { rating: true }, _count: true });
    await (this.prisma as any).shop.update({ where: { id: shopId }, data: { avgRating: agg._avg.rating as any } });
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
    const refundAmount = dto.refundAmount ?? order.finalAmount;
    // 退款金额必须是正整数，且不超过实付（防负数退款刷单）
    if (!Number.isInteger(refundAmount) || refundAmount <= 0) throw Errors.paramInvalid('退款金额不合法');
    if (refundAmount > order.finalAmount) throw Errors.refundAmount();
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
    // 先真调微信退款（out_refund_no 按订单号固定，微信侧幂等不会重复退），成功后才落库，防"显示已退款但钱没到账"
    await this.payment.createRefund(order.id, refund.refundAmount);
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
    const totalQty = await (this.prisma as any).orderItem.aggregate({ where: { orderId: order.id }, _sum: { qty: true } });
    const dateStr = order.pickupDate.toISOString().slice(0, 10);
    if ([2, 3].includes(order.status)) {
      await this.releaseCapacity(order.shopId, dateStr, totalQty._sum.qty || 0);
    }
    // 回补固定库存（下单时已扣减）
    const refundItems = await (this.prisma as any).orderItem.findMany({ where: { orderId: order.id }, select: { productId: true, qty: true } });
    await this.restoreStock(refundItems);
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
    this.queue.enqueueNotify({ type: 'order-paid', orderId });
  }
}