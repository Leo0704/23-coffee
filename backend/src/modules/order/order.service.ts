import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { QueueService } from '../../common/queue/queue.service';
import { PaymentService } from '../payment/payment.service';
import { DeliveryService } from '../delivery/delivery.service';
import { MemberService } from '../member/member.service';
import { MaterialService } from '../material/material.service';
import { SERVE } from '../../common/utils/serve';
import { StockService } from '../stock/stock.service';
import { MEMBER } from '../member/member.constants';
import { genOrderNo, genGroupNo, pickupCodeOnPay } from '../../common/utils/id';
import { aesDecrypt, maskPhone } from '../../common/utils/crypto';
import { Errors, isAdmin } from '../../common/utils/business';
import { beijingYmd } from '../../common/utils/beijing-time';
import { getLogger } from '../../common/logger/logger';

const logger = getLogger('Order');

@Injectable()
export class OrderService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private queue: QueueService,
    private payment: PaymentService,
    private delivery: DeliveryService,
    private member: MemberService,
    private material: MaterialService,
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

  // 预约只认小分类「需提前预约」。库存空不是预约。
  private isPreorderProduct(p: any): boolean {
    return p?.categoryRel?.preorder === 1 || p?.preorder === 1;
  }

  // 是否允许积分兑换：读商品上的 redeemable（由所属小分类继承，店主在分类上配）
  private isRedeemableProduct(p: any): boolean {
    return p?.redeemable === 1;
  }

  // 下单占产能的口径：所有"无固定库存数"（stock==null）的商品都占当天产能名额。
  // 取消/退款回补必须用同一口径，否则名额只漏不回。与 create() 中 reservedQty 的累计逻辑一致。
  private async capacityQtyOf(items: { productId: number; qty: number }[]): Promise<number> {
    let n = 0;
    for (const it of items) {
      const p = await (this.prisma as any).product.findUnique({
        where: { id: it.productId },
        select: { stock: true },
      });
      if (p && (p.stock === null || p.stock === undefined)) n += it.qty;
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
    const daily = await (this.prisma as any).shopCapacityDaily.findUnique({
      where: { shopId_date: { shopId, date: day } },
    });
    if (daily?.closed || daily?.maxCapacity === 0) throw Errors.capacityClosed();
    // 产能规则已移除：未设“紧急关单”的日期不限制接单量（容量=999），库存类商品走固定库存，预约类不再按日限量。
    const used = daily?.usedCount ?? 0;
    if (999 - used < qty) throw Errors.capacityFull();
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
        const daily = await (this.prisma as any).shopCapacityDaily.findUnique({
          where: { shopId_date: { shopId, date: day } },
        });
        // 产能规则已移除：非关单日不限制（999）；关单日在上面已拦截
        const max = daily?.maxCapacity ?? 999;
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
    // 产能规则已移除：缓存扣减时同步写 daily 流水（记录用），容量不设上限
    await (this.prisma as any).shopCapacityDaily.upsert({
      where: { shopId_date: { shopId, date: day } },
      create: { shopId, date: day, maxCapacity: 999, usedCount: qty, closed: 0 },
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
    // 只归还仍归属本单的券（usedOrderId 在 create/激活时已绑定）——防 TOCTOU：
    // 若本单取消动作晚于用户新单的占用（归还 WHERE 缺归属时会把新单刚占用的同一张券打回可用，一张券抵两单）
    await (this.prisma as any).userCoupon.updateMany({
      where: { id: order.couponId, userId: order.userId, status: 2, usedOrderId: order.id },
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
    const capQty = await this.capacityQtyOf(items);
    await this.releaseCapacity(order.shopId, dateStr, capQty);
    await this.restoreStock(items, reason, order.id);
    await this.restoreCoupon(order);
    try {
      await this.member.restorePointsOnCancel(order.id);
    } catch {}
  }

  /** 关微信预支付单；skip（接口异常不可信）时拒绝本地取消，防"已取消又付款"。 */
  async canCancelUnpaid(order: any): Promise<boolean> {
    const r = await this.payment.closeWxOrder(order.orderNo);
    return r !== 'paid' && r !== 'skip';
  }

  /** 已付款后退款：回补产能（与下单同口径：无库存数商品）+ 固定库存。 */
  async restoreAfterPaidRefund(order: any, items: { productId: number; qty: number }[], releaseCap = true) {
    if (releaseCap) {
      await this.releaseCapacity(order.shopId, this.pickupDateStr(order.pickupDate), await this.capacityQtyOf(items));
    }
    await this.restoreStock(items, 'refund-restore', order.id);
  }

  // 将有件数的商品库存加回（取消/退款时调用）。没填件数的不处理。
  private async restoreStock(items: { productId: number; qty: number }[], reason: 'cancel-restore' | 'refund-restore' | 'timeout-restore', orderId?: number) {
    for (const it of items) {
      await this.stock.restore(it.productId, it.qty, reason, orderId);
    }
  }

  async preview(userId: number, dto: any) {
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    const now = new Date();
    // 消费方式归一（无 serveType 时按 deliveryType/老字段推断，见 resolveServeType）
    dto.serveType = OrderService.resolveServeType(dto);
    // 语义一致性：外卖=配送强绑定，避免“配送但算堂食”或“外卖但没运费”的错账
    if (dto.deliveryType === 2 && dto.serveType !== SERVE.DELIVERY) {
      throw Errors.paramInvalid('配送单仅支持外卖');
    }
    if (dto.serveType === SERVE.DELIVERY && dto.deliveryType !== 2) {
      throw Errors.paramInvalid('外卖单必须是配送');
    }
    // 未传日期时（堂食/兼容老客户端）默认当天；自取/外卖由小程序传真实所选日期，不再强制改今天
    if (!dto.pickupDate) {
      dto.pickupDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    }
    if (!dto.items || !dto.items.length) throw Errors.paramInvalid('请先选商品');
    await this.assertShopBookable(shop, dto.pickupDate);
    await this.assertWeekdaySale(dto);

    let totalAmount = 0;
    const items: any[] = [];
    // 双轨模型（只认小分类「需提前预约」）：
    // - 现做：下单后约 30 分钟起可取，只限当天
    // - 预约：最早次日取；打烊后下单最早后天
    let hasInstant = false;
    let hasPreorder = false;
    let preorderQty = 0;
    for (const it of dto.items) {
      const p = await (this.prisma as any).product.findUnique({
        where: { id: it.productId },
        include: { categoryRel: { select: { preorder: true, id: true, parentId: true } } },
      });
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
      items.push({ ...it, product: p, unitPrice, subtotal, _redeemable: this.isRedeemableProduct(p) });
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
      // 仅支持：单件可积分兑换商品、数量 1、自提/堂食（实付 0，不含配送）
      if (dto.deliveryType === 2) throw Errors.paramInvalid('积分兑换仅支持到店自提');
      if (!dto.items || dto.items.length !== 1 || Number(dto.items[0].qty) !== 1) {
        throw Errors.paramInvalid('积分兑换请只选 1 件商品');
      }
      const coffee = items[0]?.product;
      if (!coffee || !items[0]._redeemable) throw Errors.paramInvalid('该商品不支持积分兑换');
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
      } else if (c.type === 6) {
        // 商品兑换券：凭券免“范围（scope）内任选一件”整件免。
        // scope：{ categoryIds:[大类], subCategoryIds:[小类], productIds:[商品], specs:{[商品id]:[规格名]} }——命中任一粒度即算可兑
        const scope = c.scope || {};
        const catIds: number[] = scope.categoryIds || [];
        const subIds: number[] = scope.subCategoryIds || [];
        const prodIds: number[] = scope.productIds || [];
        const specs: Record<number, string[]> = scope.specs || {};
        if (!catIds.length && !subIds.length && !prodIds.length && !Object.keys(specs).length) {
          throw Errors.paramInvalid('该兑换券未配置可兑换范围');
        }
        // 命中判定（优先级：规格精确 > 商品 > 小类 > 大类）：
        // - 某商品若在 specs 里配了规格 → 该商品只认精确规格命中
        // - 其余按商品/小类/大类宽松命中
        const specRestricted = new Set(Object.keys(specs).map(Number));
        const inScopeBySpec = (p: any, specName: string) => (specs[Number(p.id)] || []).includes(specName);
        const inScopeLoose = (p: any): boolean => {
          const pid = Number(p.id);
          if (specRestricted.has(pid)) return false; // 该商品被规格精确约束，宽松层不算（避免绕过规格限制）
          if (prodIds.includes(pid)) return true;
          if (subIds.length && (subIds.includes(Number(p.categoryId)) || subIds.includes(Number(p.categoryRel?.id)))) return true;
          if (catIds.length) {
            const parentId = Number(p.categoryRel?.parentId);
            if (catIds.includes(Number(p.categoryId))) return true;
            if (catIds.includes(parentId)) return true;
          }
          return false;
        };
        const match = (it: any): boolean => {
          const p = it.product || {};
          if (specRestricted.has(Number(p.id))) return inScopeBySpec(p, it.specName);
          return inScopeLoose(p);
        };
        const target = (items || []).find(match);
        if (!target) throw Errors.paramInvalid('本单没有券内可兑换的商品');
        discountAmount = target.unitPrice; // 免该件单价
      } else if (!c.thresholdCents || totalAmount >= c.thresholdCents) {
        discountAmount = Math.min(c.discountCents, totalAmount);
      }
      if (discountAmount <= 0) throw Errors.paramInvalid('未满该券使用门槛');
    }
    const finalAmount = Math.max(0, totalAmount + deliveryFee - discountAmount);
    return { totalAmount, freightAmount: deliveryFee, discountAmount, finalAmount, pointsUsed };
  }

  /**
   * 混合下单（一次付、系统自动拆单）：请求里 items 分属多个交付日(如咖啡今天+蛋糕周六)时，
   * 按“交付日+起始时段”把 items 拆成多张独立订单（各自时间/状态/扣料），
   * 再建一个合并支付组 OrderGroup（微信只付组号一次）。
   * 组内每张子单继续走既有的单订单模型——工作台/扣料/状态机零改动。
   */
  async createGroup(userId: number, dto: any) {
    // 混合单仅面向顾客自助：不走收银台(paidByAdmin)，收银台保持店主拆单
    if (dto?.usePoints) throw Errors.paramInvalid('积分兑换仅支持单个商品整单兑换，混合单请分开下单或用券');
    const items = (dto?.items || []).filter((it: any) => it && Number(it.productId) > 0);
    if (items.length < 2) throw Errors.paramInvalid('混合单至少需要两件不同交付时间的商品');
    const todayStr = (now: Date) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const now = new Date();
    // 每个商品的实际交付日：item 自带 pickupDate，缺省取整单日期/今天
    const defaultDate = dto.pickupDate || todayStr(now);
    // 分组 key = 交付日 + 起始时段（同一天同时段的归一张子单；时段不同即使同天也拆开）
    const groups = new Map<string, any[]>();
    const groupKey = (it: any) => {
      const date = it.pickupDate || defaultDate;
      return `${date}|${it.pickupTimeStart || ''}|${it.pickupTimeEnd || ''}`;
    };
    for (const it of items) {
      const k = groupKey(it);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(it);
    }
    if (groups.size < 2) {
      // 全部同一交付时 → 就是普通单，走原路径
      return this.create(userId, dto);
    }

    // —— 券：混合单整组用一张券。先按整组商品额预验券（无效则没建任何单，直接拒）——
    // 组商品总额需先估算：遍历 items 取价。子单各自按原价建，券优惠在成功后分摊。
    let groupCoupon: any = null;
    let groupDiscount = 0;
    if (dto.couponId) {
      const now2 = new Date();
      const uc = await (this.prisma as any).userCoupon.findFirst({
        where: { id: dto.couponId, userId, status: 1, validFrom: { lte: now2 }, validTo: { gte: now2 } },
        include: { coupon: true },
      });
      if (!uc) throw Errors.couponExpired();
      // 商品兑换券在混合单中暂不支持（免“某件商品整件价”需落到具体子单，优惠分摊语义复杂）——提示分开下单
      if (uc.coupon.type === 6) throw Errors.paramInvalid('兑换券暂不支持混合单，请分开下单或换用其它券');
      // 整组商品总额：items 逐个按规格价累加
      const ids = [...new Set(items.map((it: any) => Number(it.productId)))];
      const prods = await (this.prisma as any).product.findMany({ where: { id: { in: ids } } });
      const priceBy = new Map<number, any>(prods.map((p: any) => [p.id, p]));
      let goodsTotal = 0;
      for (const it of items) {
        const p = priceBy.get(Number(it.productId));
        if (!p) continue;
        let price = p.basePrice;
        if (p.specType === 2 && p.specConfig && it.specName) {
          const spec = (p.specConfig as any[]).find((s: any) => s.name === it.specName);
          if (spec) price = spec.price;
        }
        goodsTotal += price * (it.qty || 1);
      }
      const c = uc.coupon;
      let d = 0;
      if (c.type === 4) d = goodsTotal; // 免单券（运费另算：组运费也免？现有免单=整单含运费，混合单运费=Σ子单，此处只按商品额，运费在分摊处补免）
      else if (c.type === 5) {
        const rate = Number(c.discountRate ?? 1);
        d = Math.min(goodsTotal, Math.round(goodsTotal * (1 - rate)));
      } else if (!c.thresholdCents || goodsTotal >= c.thresholdCents) {
        d = Math.min(c.discountCents, goodsTotal);
      }
      if (d <= 0) throw Errors.paramInvalid('未满该券使用门槛');
      groupCoupon = { uc, coupon: c, goodsTotal };
      groupDiscount = d;
    }

    // 逐组建子单（复用既有 create 的完整校验/扣库存/建单；子单不单独走券，券由组统一处理）
    const created: any[] = [];
    try {
      for (const [k, gItems] of groups) {
        const [date, ts, te] = k.split('|');
        const subDto: any = {
          ...dto,
          items: gItems,
          pickupDate: date || defaultDate,
          pickupTimeStart: ts || dto.pickupTimeStart,
          pickupTimeEnd: te || dto.pickupTimeEnd,
          couponId: undefined,
          usePoints: false,
        };
        // 组内子单静默建单：不逐单发“新订单”订阅消息（避免混合单拆 N 单轰炸），组建成后统一通知一次
        const sub = await this.create(userId, subDto, { silentCreate: true });
        created.push(sub);
      }
    } catch (e) {
      // 某组失败：把已建成的子单全部作废回滚（防“付一半留一半”）；券尚未占用，无需退
      for (const c of created) {
        try {
          await this.cancelSubForRollback(c.orderId);
        } catch (e2: any) {
          logger.error({ orderId: c.orderId, err: e2?.message || e2 }, 'group-rollback cancel-failed');
        }
      }
      throw e;
    }

    // 建合并支付组：券优惠按各子单应付额占比分摊（整数分，余数给最后一单），保证 Σ子单final = 组final
    let group: any;
    try {
    group = await (this.prisma as any).$transaction(async (tx: any) => {
      const totalGoods = created.reduce((s: number, c: any) => s + (c.totalAmount || 0), 0);
      const totalFreight = created.reduce((s: number, c: any) => s + (c.freightAmount || 0), 0);
      const totalFinal = created.reduce((s: number, c: any) => s + (c.finalAmount || 0), 0);
      // 券优惠额 = 预验算出的组折扣；免单券（type=4）连运费一起免
      let discount = groupDiscount;
      if (groupCoupon?.coupon?.type === 4) discount = totalFinal; // 免单：含运费全额
      discount = Math.min(discount, totalFinal);
      // 优惠分摊到各子单（按 finalAmount 占比）：先 floor 均摊，再把余数从第一单起逐单补 1 分，保证 Σshare=discount 且每单不减成负数
      const n = created.length;
      const base = created.map((c: any) => c.finalAmount || 0);
      const baseSum = base.reduce((a: number, b: number) => a + b, 0) || 1;
      const shares = base.map((b: number) => Math.min(b, Math.floor((b / baseSum) * discount)));
      let diff = discount - shares.reduce((a: number, b: number) => a + b, 0);
      for (let i = 0; i < n && diff > 0; i++) {
        const room = base[i] - shares[i];
        const add = Math.min(room, diff);
        shares[i] += add;
        diff -= add;
      }
      const subFinal: number[] = base.map((b: number, i: number) => Math.max(0, b - shares[i]));
      const g = await tx.orderGroup.create({
        data: {
          groupNo: genGroupNo(),
          userId,
          shopId: dto.shopId,
          status: 1,
          deliveryType: dto.deliveryType || 1,
          serveType: dto.serveType || 2,
          goodsAmount: totalGoods,
          freightAmount: totalFreight,
          discountAmount: discount,
          finalAmount: Math.max(0, totalFinal - discount),
          couponId: groupCoupon ? dto.couponId : null,
        },
      });
      // 更新各子单金额（分摊后）并回填组
      for (let i = 0; i < n; i++) {
        const c = created[i];
        await tx.order.updateMany({
          where: { id: c.orderId },
          data: {
            groupId: g.id,
            discountAmount: Math.max(0, (c.discountAmount || 0) + (base[i] - subFinal[i])),
            finalAmount: subFinal[i],
          },
        });
      }
      // 占用券：状态 1→2，usedOrderId 指向第一张子单（退款按组处理时整组退）
      if (groupCoupon) {
        const claimed = await tx.userCoupon.updateMany({
          where: { id: dto.couponId, userId, status: 1 },
          data: { status: 2, usedAt: new Date(), usedOrderId: created[0]?.orderId },
        });
        if (claimed.count !== 1) throw Errors.couponUsed();
      }
      return g;
    });

    // 0 元混合单（免单券整组免）：直接视为已支付——与单订单 0 元单一致，激活组+全部子单，否则卡死在待付款
    if (group.finalAmount === 0) {
      await this.activateGroupAsPaid(group.id, 0, null);
    }
    // 组建成：统一发一次“新订单”通知（用第一张子单，避免拆 N 单逐个轰炸）
    if (created.length) {
      this.queue.enqueueNotify({ type: 'order-created', orderId: created[0].orderId });
    }
    } catch (e) {
      // 建组事务失败（如并发抢券/金额异常）：作废已建子单，防孤儿单残留
      for (const c of created) {
        try {
          await this.cancelSubForRollback(c.orderId);
        } catch (e2: any) {
          logger.error({ orderId: c.orderId, err: e2?.message || e2 }, 'group-tx rollback sub-failed');
        }
      }
      throw e;
    }

    return {
      groupId: group.id,
      groupNo: group.groupNo,
      totalAmount: group.goodsAmount,
      freightAmount: group.freightAmount,
      discountAmount: group.discountAmount,
      finalAmount: group.finalAmount,
      orders: created.map((c: any) => ({ orderId: c.orderId, orderNo: c.orderNo, finalAmount: c.finalAmount })),
      payParams: null,
    };
  }

  /** 组级“视为已支付”激活（0元单用）：组置已付 + 子单全置已付出码 + 扣料 + 会员副作用（各自幂等） */
  private async activateGroupAsPaid(groupId: number, payMethod: number, tradeNo: string | null) {
    const svc = this.prisma as any;
    const g = await svc.orderGroup.findUnique({ where: { id: groupId } });
    if (!g || g.status !== 1) return;
    await svc.orderGroup.updateMany({ where: { id: groupId, status: 1 }, data: { status: 2, payTime: new Date(), paidAmount: 0, payMethod, payTradeNo: tradeNo } });
    const subs = await svc.order.findMany({ where: { groupId, status: 1 } });
    for (const s of subs) {
      try {
        const r = await svc.order.updateMany({
          where: { id: s.id, status: 1 },
          data: { status: 2, payTime: new Date(), paidAmount: 0, payMethod, pickupCode: pickupCodeOnPay(s.deliveryType) },
        });
        if (r.count !== 1) continue;
        await svc.orderStatusLog.create({
          data: { orderId: s.id, fromStatus: 1, toStatus: 2, operatorType: 2, note: 'free-group' },
        });
        try {
          await this.material.deductForOrder(s.id);
        } catch (e: any) {
          logger.error({ orderId: s.id, err: e?.message || e }, 'group-free deduct');
        }
        try {
          await this.member.onOrderPaid(s.id);
        } catch (e: any) {
          logger.error({ orderId: s.id, err: e?.message || e }, 'group-free member');
        }
      } catch (e: any) {
        logger.error({ orderId: s.id, err: e?.message || e }, 'group-free activate');
      }
    }
  }

  // 混合单回滚：作废某张已建子单（未付款单置取消并回滚其副作用，静默安全）
  private async cancelSubForRollback(orderId: number) {
    const order = await (this.prisma as any).order.findUnique({ where: { id: orderId } });
    if (!order || order.status !== 1) return;
    await (this.prisma as any).order.update({ where: { id: orderId }, data: { status: 10, cancelledAt: new Date() } });
    const items = (order.items || []).map((it: any) => ({ productId: it.productId, qty: it.qty }));
    try {
      await this.releaseUnpaidSideEffects(order, items, 'cancel-restore');
    } catch (e: any) {
      logger.error({ orderId, err: e?.message || e }, 'group-rollback release-failed');
    }
  }

  async create(userId: number, dto: any, opts?: { paidByAdmin?: boolean; memberUserId?: number; silentCreate?: boolean }) {
    const prev = await this.preview(userId, dto);
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    const paidByAdmin = !!opts?.paidByAdmin;
    // 收银台“会员代点单”：管理员指定目标会员时，单挂该会员名下（否则现金单默认挂店主，当散客）
    const memberUserId = opts?.memberUserId || null;
    // 消费方式：下单即定格（堂食/打包/外卖），后续扣包装与展示都按它
    const serveType = OrderService.resolveServeType(dto);
    // 管理员替到店顾客下单：已线下收款，禁优惠券/积分（不涉及会员体系）
    if (paidByAdmin && (dto.couponId || dto.usePoints)) throw Errors.paramInvalid('到店现金单不支持优惠券/积分');
    // 收银台“会员代点单”：指定了会员 → 整单挂到该会员名下（券/积分/落库全归属会员）；否则现金单挂店主当散客
    if (memberUserId) userId = memberUserId;

    // 会员=手机号：顾客自助下单前必须已绑手机号（散客收银台代下单不受限）。
    // 未绑 → 明确提示引导授权，避免产生“无身份可寻”的孤儿会员资产。
    if (!paidByAdmin) {
      const buyer = await (this.prisma as any).user.findUnique({ where: { id: userId }, select: { phoneEncrypted: true, role: true } });
      if (!buyer?.phoneEncrypted && buyer?.role !== 2) {
        throw Errors.phoneNotAuth();
      }
    }

    const [y, m, d] = dto.pickupDate.split('-').map(Number);
    // @db.Date 按 UTC 存储：用 UTC 构造，否则 +8 时区会把日期提前一天
    const pickDate = new Date(Date.UTC(y, m - 1, d));
    const orderItems: any[] = [];
    // 已成功扣减库存的商品，中途失败时用于回滚
    const deducted: { productId: number; qty: number }[] = [];
    let reservedQty = 0;
    const reservedDate = dto.pickupDate;
    // 收银台（paidByAdmin）禁现做+预约混单：单级一个取餐时间表达不了两种交付节奏。顾客自助单不拦。
    let _hasInstant = false;
    let _hasPreorder = false;
    for (const it of dto.items) {
      const p = await (this.prisma as any).product.findUnique({ where: { id: it.productId } });
      if (!p || !p.isActive) {
        await this.restoreStock(deducted, 'cancel-restore');
        throw Errors.productOff();
      }
      if (this.isPreorderProduct(p)) _hasPreorder = true;
      else _hasInstant = true;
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
        productSnapshot: { name: p.name, mainImages: p.mainImages, basePrice: p.basePrice },
        specName: it.specName,
        customOptions: it.customOptions,
        qty: it.qty,
        unitPrice,
        subtotal,
      });
    }
    // 收银台混单拦截放在库存扣减完成后：若违反则回滚已扣库存再拒（不产生半截单）
    if (paidByAdmin && _hasInstant && _hasPreorder) {
      await this.restoreStock(deducted, 'cancel-restore');
      throw Errors.paramInvalid('收银台需将现做与需预订的商品分开下单（蛋糕请另开一单，选好预约日期）');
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
        await this.member.deductPoints(userId, prev.pointsUsed, MEMBER.POINT_REDEEM, null, '积分兑换');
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
    // 每步回滚各自接错：单步失败不阻断其他步，至少记错误日志可追查
    const rollback = async () => {
      if (useCoupon) {
        try {
          await (this.prisma as any).userCoupon.updateMany({
            where: { id: dto.couponId, userId, status: 2 },
            data: { status: 1, usedAt: null },
          });
        } catch (e: any) {
          logger.error({ couponId: dto.couponId, userId, err: e?.message || e }, 'order-rollback coupon-failed');
        }
      }
      if (usePoints) {
        try {
          await this.member.addPoints(userId, prev.pointsUsed, MEMBER.POINT_REFUND, null, '下单失败返还积分');
        } catch (e: any) {
          logger.error({ userId, points: prev.pointsUsed, err: e?.message || e }, 'order-rollback points-failed');
        }
      }
      try {
        await undoCapacity();
      } catch (e: any) {
        logger.error({ shopId: dto.shopId, qty: reservedQty, err: e?.message || e }, 'order-rollback capacity-failed');
      }
      try {
        await this.restoreStock(deducted, 'cancel-restore');
      } catch (e: any) {
        logger.error({ deducted, err: e?.message || e }, 'order-rollback stock-failed');
      }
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
            serveType,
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
        data: { status: 2, payTime: new Date(), paidAmount: 0, payMethod: 0, pickupCode: pickupCodeOnPay(dto.deliveryType) },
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
        // 0元单直接视为已支付，同步扣耗材（幂等）
        try {
          await this.material.deductForOrder(order.id);
        } catch (e: any) {
          logger.error({ orderId: order.id, err: e?.message || e }, 'material.deductForOrder');
        }
        this.queue.enqueueNotify({ type: 'order-paid', orderId: order.id });
      }
    } else if (paidByAdmin) {
      // 管理员替到店顾客下单：顾客已扫码/现金付款，直接置为已付款并出取货码。
      // 仅留记录：不走微信支付回调，也不触发积分/满额/抽奖等会员副作用。
      const u = await (this.prisma as any).order.updateMany({
        where: { id: order.id, status: 1 },
        data: { status: 2, payTime: new Date(), paidAmount: prev.finalAmount, payMethod: 9, pickupCode: pickupCodeOnPay(dto.deliveryType) },
      });
      if (u.count === 1) {
        await (this.prisma as any).orderStatusLog.create({
          data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 3, operatorId: userId, note: 'admin-cash-order' },
        });
        // 现金单即付即出，同步扣耗材（幂等）
        try {
          await this.material.deductForOrder(order.id);
        } catch (e: any) {
          logger.error({ orderId: order.id, err: e?.message || e }, 'material.deductForOrder');
        }
        // 会员代点单：挂真实会员名下 → 也触发会员权益（积分/满额，onOrderPaid 内部幂等）；散客单不触发
        if (memberUserId) {
          try {
            await this.member.onOrderPaid(order.id);
          } catch (e: any) {
            logger.error({ orderId: order.id, err: e?.message || e }, 'admin-cash-order member-benefits');
          }
        }
        // 现金单顾客在店等候，无需发微信订阅消息
      }
    } else if (!opts?.silentCreate) {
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

  /** 消费方式归一：优先 dto.serveType；没有则回退到旧模式字段（兼容老客户端/收银台不传）
   *  - deliveryType=2(配送) 且没给 serveType → 外卖(3)
   *  - 其余 → 打包(2)（老单/堂食不选时间也按打包，避免漏扣包装） */
  private static resolveServeType(dto: any): number {
    const s = Number(dto?.serveType);
    if (s === SERVE.DINE || s === SERVE.PACK || s === SERVE.DELIVERY) return s;
    if (dto?.serveMode === 'dine') return SERVE.DINE;
    if (dto?.serveMode === 'delivery' || Number(dto?.deliveryType) === 2) return SERVE.DELIVERY;
    return SERVE.PACK;
  }

  /** 订单 JSON 里补 serveType（展示字段，不依赖 DB 默认） */
  private static decorateServe(o: any): any {
    if (o && o.serveType == null) {
      // 旧单无此列：deliveryType=2 的外卖单记外卖，否则记打包（历史单基本外带）
      o.serveType = Number(o.deliveryType) === 2 ? SERVE.DELIVERY : SERVE.PACK;
    }
    return o;
  }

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
    // —— 营业窗口（支持跨天，如开门06:00 打烊02:00 = 次日凌晨2点）——
    // 统一为“相对营业日开始日 0 点的绝对分钟”：打烊若早于开门视为次日（+1440）
    const openRaw = OrderService.fmtHHmm(shop?.pickupStart) || '10:00';
    const closeRaw = OrderService.fmtHHmm(shop?.pickupEnd) || '20:00';
    let openMin = OrderService.hhmmToMin(openRaw);
    let closeMin = OrderService.hhmmToMin(closeRaw);
    if (closeMin < openMin) closeMin += 1440; // 跨天：打烊<开门 = 次日打烊
    const dayTail = closeMin > 1440 ? closeMin - 1440 : 0; // 当天 0:00~tail 是跨天营业尾巴（凌晨可约）
    const nowAbs = now.getHours() * 60 + now.getMinutes(); // 当天 0 点起分钟
    // 营业中：白天 [openMin, 当天打烊点) 或 凌晨尾巴 [0, dayTail)。
    // 当天打烊点 = 跨天则 24:00，否则 closeMin（如 20:00）——避免打烊后误判营业
    const dayCloseMin = closeMin >= 1440 ? 1440 : closeMin;
    const openNow = (nowAbs >= openMin && nowAbs < dayCloseMin) || (nowAbs < dayTail);
    // 打烊中（dayTail ~ openMin 之间，如凌晨2点~6点）：今天不接新单
    if (kinds.hasInstant && !openNow) {
      throw Errors.paramInvalid('现在已打烊，明天开门后再来下单');
    }

    // —— 第 1 关：日期级最小门槛 ——
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    const dayDiff = dateStr
      ? Math.round(((() => { const [yy, mo, dd] = dateStr.split('-').map(Number); return new Date(yy, mo - 1, dd, 0, 0, 0); })().getTime() - todayStart.getTime()) / 86400000)
      : 0;
    if (dayDiff < 0) throw Errors.paramInvalid('取餐日期不能早于今天');
    // 现做：只限当天。凌晨下单(nowAbs<dayTail)时“今天”指当前日历日，取餐即凌晨，允许 dayDiff=0；
    // 跨天店：白天下单选“次日凌晨尾巴时段”也允许（时段段会校验归属）
    const _nightSlotPick = kinds.hasInstant && dayDiff === 1 && dayTail > 0 && dto.pickupTimeStart && OrderService.hhmmToMin(dto.pickupTimeStart) < dayTail;
    if (kinds.hasInstant && dayDiff !== 0 && !_nightSlotPick) {
      throw Errors.paramInvalid('现做商品仅支持当天取餐');
    }
    // 预约类：最早次日取；打烊中最早“后天”（跨天店：凌晨也属前一营业日尾，预约次日=今天开门后）
    if (kinds.hasPreorder && dateStr) {
      const earliestDay = openNow ? 1 : 2;
      if (dayDiff < earliestDay) {
        const when = earliestDay === 1 ? '明天' : '后天';
        throw Errors.paramInvalid(`蛋糕等预约商品需提前预订，最早 ${when} 可取`);
      }
    }

    // 没选时段：日期门槛已过（堂食/收银台无时段单到此结束）
    const start = dto.pickupTimeStart;
    if (!start) return;
    if (!dto.pickupDate) throw Errors.paramInvalid('缺少取餐日期');
    const chosenMin = OrderService.hhmmToMin(start);
    // 时段归属：白天段 [openMin,1440) / 凌晨尾巴段 [0,dayTail)。
    // 凌晨尾巴时段属于哪个日期取决于下单时刻：凌晨下单(nowInTail)→今天凌晨；白天下单→次日凌晨。
    const nowInTail = nowAbs < dayTail;
    const isNightSlot = dayTail > 0 && chosenMin < dayTail;
    const isDaySlot = chosenMin >= openMin && chosenMin < 1440;
    if (!isNightSlot && !isDaySlot) {
      throw Errors.paramInvalid('请选择营业时间内的取餐时段');
    }
    if (isNightSlot) {
      const expectDay = nowInTail ? 0 : 1; // 凌晨下单=今天尾巴；白天下单=次日凌晨
      if (dayDiff !== expectDay) {
        throw Errors.paramInvalid(nowInTail ? '该时段属今天凌晨' : '该时段是次日凌晨，请把日期选到明天');
      }
    } else if (kinds.hasInstant && dayDiff !== 0) {
      throw Errors.paramInvalid('现做商品仅支持当天取餐');
    }

    // —— 第 2 关：最早可做/可取时刻（统一“当天 0 点起”刻度；白天下单最早可取可能跨到 1440+ 次日凌晨）——
    if (kinds.hasInstant) {
      const effEarliest = nowAbs + 30;
      if (dayTail === 0 && effEarliest >= 1440) {
        // 不跨天店且最早已过午夜：约不了今天
        throw Errors.paramInvalid('现在太晚了，明天再来下单吧');
      }
      const fmtEarliest = (e: number) => {
        if (e >= 1440 && dayTail > 0) return `次日 ${OrderService.minToHHmm(e - 1440)}`;
        if (e >= 1440) return OrderService.minToHHmm(e % 1440);
        return OrderService.minToHHmm(e);
      };
      if (nowInTail) {
        // 凌晨营业中下单：时段也在当天凌晨刻度，直接比
        if (chosenMin < effEarliest) {
          throw Errors.paramInvalid(`该时段太赶啦，最早 ${OrderService.minToHHmm(effEarliest)} 可取`);
        }
      } else if (chosenMin >= openMin) {
        // 白天选白天时段
        if (chosenMin < effEarliest) {
          throw Errors.paramInvalid(`该时段太赶啦，最早 ${fmtEarliest(effEarliest)} 可取`);
        }
      } else {
        // 白天选次日凌晨尾巴时段：effChosen = 1440+chosenMin
        const effChosen = 1440 + chosenMin;
        if (effChosen < effEarliest) {
          throw Errors.paramInvalid(`该时段太赶啦，最早 ${fmtEarliest(effEarliest)} 可取`);
        }
      }
    }
    if (kinds.hasPreorder) {
      const startDay = openNow ? 1 : 2;
      const openDayAbs = startDay * 1440 + openMin;
      const chosenDayAbs = dayDiff * 1440 + chosenMin;
      if (chosenDayAbs < openDayAbs) {
        const when = startDay === 1 ? '明天' : '后天';
        throw Errors.paramInvalid(`该时段太赶啦，最早 ${when} ${OrderService.minToHHmm(openMin)} 起可取`);
      }
    }
  }

  async list(userId: number, status?: string, page = 1, pageSize = 20, excludeGroupIds: number[] = []) {
    // 分页参数钳制：页码最小 1、每页最多 100，防拖垮数据库
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const where: any = { userId, deletedAt: null };
    if (status) {
      // 支持逗号分隔多状态：如 "4,5,6,7" 表示所有待取货状态
      const arr = status.split(',').map((s) => Number(s)).filter((n) => Number.isInteger(n));
      if (arr.length) where.status = { in: arr };
    }
    // 客户端翻页时排除“已在前面页整组展示过”的组合单子单，防跨页重复折叠
    const ex = excludeGroupIds.filter((n) => Number.isInteger(n));
    const rowsWhere: any = { ...where };
    if (ex.length) rowsWhere.OR = [{ groupId: null }, { groupId: { notIn: ex } }];
    const [rows, total] = await Promise.all([
      (this.prisma as any).order.findMany({
        where: rowsWhere,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { items: true, shop: true },
      }),
      (this.prisma as any).order.count({ where: rowsWhere }),
    ]);
    // 混合单合并展示：同 groupId 的子单折叠成一个“组合条目”，展示合计+各子单摘要
    const groups = new Map<number, any[]>();
    const singles: any[] = [];
    for (const o of rows) {
      if (o.groupId) {
        if (!groups.has(o.groupId)) groups.set(o.groupId, []);
        groups.get(o.groupId)!.push(o);
      } else singles.push(o);
    }
    // 组整组展示：某组子单横跨分页边界时，把该组全部子单取全（防止只显示一半）
    for (const gid of groups.keys()) {
      const full = await (this.prisma as any).order.findMany({
        where: { userId, deletedAt: null, groupId: gid, ...(status ? { status: { in: status.split(',').map((s) => Number(s)).filter((n) => Number.isInteger(n)) } } : {}) },
        orderBy: { id: 'asc' },
      });
      if (full.length > groups.get(gid)!.length) groups.set(gid, full);
    }
    const groupIds = [...groups.keys()];
    const groupMeta = groupIds.length
      ? await (this.prisma as any).orderGroup.findMany({
          where: { id: { in: groupIds }, userId },
          select: { id: true, groupNo: true, status: true, finalAmount: true, createdAt: true },
        })
      : [];
    const metaById = new Map<number, any>(groupMeta.map((g: any) => [g.id, g]));
    const merged: any[] = singles.map((o: any) => OrderService.decorateServe(OrderService.decoratePickup(o)));
    for (const [gid, subs] of groups) {
      const meta = metaById.get(gid);
      if (!meta) { // 组不存在（异常）：子单各自成行兜底
        merged.push(...subs.map((o: any) => OrderService.decorateServe(OrderService.decoratePickup(o))));
        continue;
      }
      // 组状态 = 语义折叠：任一子单待付=待付(1)；全完成=完成(8)；其余=已付款(2)
      const allDone = subs.every((s: any) => s.status === 8);
      const anyPending = subs.some((s: any) => s.status === 1);
      const groupStatus = allDone ? 8 : anyPending ? 1 : 2;
      const totalFinal = subs.reduce((s2: number, x: any) => s2 + (x.finalAmount || 0), 0);
      merged.push({
        id: -gid, // 负 id 标记为“组合条目”，前端据此点进组详情
        orderNo: meta.groupNo,
        userId,
        shopId: subs[0]?.shopId,
        status: groupStatus,
        deliveryType: subs[0]?.deliveryType,
        serveType: subs[0]?.serveType,
        finalAmount: meta.finalAmount || totalFinal,
        createdAt: meta.createdAt || subs[0]?.createdAt,
        pickupDate: null,
        _isGroup: true,
        _groupId: gid,
        _subCount: subs.length,
        _subs: subs.map((s: any) => ({
          id: s.id,
          orderNo: s.orderNo,
          status: s.status,
          finalAmount: s.finalAmount,
          _date: String(s.pickupDate || '').slice(0, 10),
          _time: OrderService.fmtHHmm(s.pickupTimeStart),
        })),
        items: [{ productSnapshot: { name: `${subs.length} 件商品 · 分开交付` } }],
      });
    }
    // 排序：合并条目保持其在原列表位置（按 createdAt desc）
    merged.sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return {
      list: merged,
      total,
      page,
      pageSize,
      hasMore: page * pageSize < total,
    };
  }

  /** 组合单详情：返回组头 + 组内全部子单（各自完整字段） */
  async groupDetail(userId: number, groupId: number) {
    const g = await (this.prisma as any).orderGroup.findUnique({ where: { id: groupId } });
    if (!g || g.userId !== userId) throw Errors.orderNotFound();
    const subs = await (this.prisma as any).order.findMany({
      where: { groupId: g.id, deletedAt: null },
      include: { items: true },
      orderBy: { id: 'asc' },
    });
    return {
      groupId: g.id,
      groupNo: g.groupNo,
      status: g.status,
      finalAmount: g.finalAmount,
      createdAt: g.createdAt,
      orders: subs.map((o: any) => OrderService.decorateServe(OrderService.decoratePickup(o))),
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
    return OrderService.decorateServe(OrderService.decoratePickup(order));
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

  /** 混合单组支付：微信只认组号一次付 */
  async payGroup(userId: number, groupId: number) {
    const g = await (this.prisma as any).orderGroup.findUnique({ where: { id: groupId } });
    if (!g) throw Errors.orderNotFound();
    if (g.userId !== userId) throw Errors.noPermission();
    if (g.status !== 1) throw Errors.orderStatus();
    if ((g.finalAmount || 0) <= 0) {
      return { groupId: g.id, payParams: null, pickupCodePreview: null };
    }
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId } });
    if (!user?.openid) throw Errors.wxApiError();
    const { payParams } = await this.payment.createJsapiGroup(g.id, user.openid);
    return { groupId: g.id, payParams, pickupCodePreview: null };
  }

  /** 余额支付：订单翻转 + 扣余额 + 日志/流水 全在一个事务内，杜绝“单已付款但余额未扣” */
  async payWithBalance(userId: number, id: number) {
    const order = await (this.prisma as any).order.findUnique({ where: { id } });
    if (!order) throw Errors.orderNotFound();
    if (order.userId !== userId) throw Errors.noPermission();
    if (order.status !== 1) throw Errors.orderStatus();
    const amount = order.finalAmount || 0;
    if (amount <= 0) throw Errors.paramInvalid('该订单无需支付');
    // 快速失败（非事务）：余额明显不足先给友好提示，不开事务
    const me = await (this.prisma as any).user.findUnique({ where: { id: userId }, select: { balance: true } });
    if ((me?.balance ?? 0) < amount) throw Errors.paramInvalid('余额不足');
    const tradeNo = `BAL${order.orderNo}`;
    // 事务：幂等门闩（status:1 才翻转）+ 原子扣余额（gte 守卫）+ 状态日志 + 支付流水，一并提交
    await (this.prisma as any).$transaction(async (tx: any) => {
      const u = await tx.order.updateMany({
        where: { id, status: 1 },
        data: { status: 2, payTime: new Date(), paidAmount: amount, payMethod: 2, pickupCode: pickupCodeOnPay(order.deliveryType) },
      });
      if (u.count !== 1) throw Errors.orderStatus(); // 已被处理/取消，整个事务回滚
      await this.member.deductBalance(userId, amount, MEMBER.BALANCE_PAY, { orderId: id, remark: '余额支付' }, tx);
      await tx.orderStatusLog.create({
        data: { orderId: id, fromStatus: 1, toStatus: 2, operatorType: 2, operatorId: userId, note: 'balance-pay' },
      });
      await tx.paymentTransaction.upsert({
        where: { tradeNo },
        create: { orderId: id, userId, type: 1, amount, tradeNo, status: 2, finishedAt: new Date() },
        update: { status: 2, finishedAt: new Date() },
      });
    });
    // 事务提交后再跑会员副作用与通知（各自幂等，失败不阻断支付）
    try {
      await this.member.onOrderPaid(id);
    } catch (e: any) {
      logger.error({ orderId: id, err: e?.message || e }, 'member.onOrderPaid balance');
    }
    // 支付成功后按配方扣耗材（幂等，失败不影响支付，定时补跑兜底），与微信/现金/0元单一致
    try {
      await this.material.deductForOrder(id);
    } catch (e: any) {
      logger.error({ orderId: id, err: e?.message || e }, 'material.deductForOrder balance');
    }
    this.queue.enqueueNotify({ type: 'order-paid', orderId: id });
    return { ok: true, orderId: id };
  }

  /** 混合单组余额支付：整组扣一次余额，组内待付子单一并激活 */
  async payGroupWithBalance(userId: number, groupId: number) {
    const g = await (this.prisma as any).orderGroup.findUnique({ where: { id: groupId } });
    if (!g) throw Errors.orderNotFound();
    if (g.userId !== userId) throw Errors.noPermission();
    if (g.status !== 1) throw Errors.orderStatus();
    const amount = g.finalAmount || 0;
    if (amount <= 0) throw Errors.paramInvalid('该订单无需支付');
    const me = await (this.prisma as any).user.findUnique({ where: { id: userId }, select: { balance: true } });
    if ((me?.balance ?? 0) < amount) throw Errors.paramInvalid('余额不足');
    const orders = await (this.prisma as any).order.findMany({ where: { groupId: g.id, status: 1 } });
    if (!orders.length) throw Errors.orderStatus();
    // 待付子单合计必须=整组应付：防止个别子单已被取消/漂移时仍按全款扣余额（收全款少发货）
    const creditSum = orders.reduce((a: number, o: any) => a + (Number(o.finalAmount) || 0), 0);
    if (creditSum !== Number(amount)) throw Errors.paramInvalid('订单状态已变化，请刷新后重试');
    const tradeNo = `BAL${g.groupNo}`;
    await (this.prisma as any).$transaction(async (tx: any) => {
      const u = await tx.orderGroup.updateMany({
        where: { id: groupId, status: 1 },
        data: { status: 2, payTime: new Date(), paidAmount: amount, payMethod: 2 },
      });
      if (u.count !== 1) throw Errors.orderStatus();
      await this.member.deductBalance(userId, amount, MEMBER.BALANCE_PAY, { orderId: orders[0].id, remark: '余额支付（混合单）' }, tx);
      for (const order of orders) {
        const r = await tx.order.updateMany({
          where: { id: order.id, status: 1 },
          data: {
            status: 2,
            payTime: new Date(),
            paidAmount: order.finalAmount,
            payMethod: 2,
            pickupCode: pickupCodeOnPay(order.deliveryType),
          },
        });
        if (r.count !== 1) continue;
        await tx.orderStatusLog.create({
          data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 2, operatorId: userId, note: 'balance-pay-group' },
        });
      }
      await tx.paymentTransaction.upsert({
        where: { tradeNo },
        create: { orderId: orders[0].id, userId, type: 1, amount, tradeNo, status: 2, finishedAt: new Date() },
        update: { status: 2, finishedAt: new Date() },
      });
    });
    for (const order of orders) {
      try {
        await this.member.onOrderPaid(order.id);
      } catch (e: any) {
        logger.error({ orderId: order.id, err: e?.message || e }, 'member.onOrderPaid group-balance');
      }
      try {
        await this.material.deductForOrder(order.id);
      } catch (e: any) {
        logger.error({ orderId: order.id, err: e?.message || e }, 'material.deductForOrder group-balance');
      }
      this.queue.enqueueNotify({ type: 'order-paid', orderId: order.id });
    }
    return { ok: true, groupId };
  }

  async cancel(userId: number, id: number, reason?: string) {
    const order = await (this.prisma as any).order.findUnique({ where: { id } });
    if (!order) throw Errors.orderNotFound();
    if (order.userId !== userId) throw Errors.noPermission();
    if (order.status !== 1) throw Errors.orderStatus();
    if (!(await this.canCancelUnpaid(order))) {
      throw Errors.paramInvalid('订单已支付，请刷新后再看');
    }
    // 原子抢占：只有状态仍为 1 时才能取消，并发双击第二次抢不到，库存/产能只回补一次
    const r = await (this.prisma as any).order.updateMany({
      where: { id: order.id, status: 1 },
      data: { status: 10, cancelledAt: new Date() },
    });
    if (r.count !== 1) throw Errors.orderStatus();
    const cancelItems = await (this.prisma as any).orderItem.findMany({ where: { orderId: order.id }, select: { productId: true, qty: true } });
    await this.releaseUnpaidSideEffects(order, cancelItems, 'cancel-restore');
    await (this.prisma as any).orderStatusLog.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: 10, operatorType: 2, operatorId: userId, note: reason || 'cancel' },
    });
    return { ok: true };
  }

  /** 取消整个组合单（未付款）：组内全部子单置取消 + 回补 + 退券（券跟组）。 */
  async cancelGroup(userId: number, groupId: number, reason?: string) {
    const g = await (this.prisma as any).orderGroup.findUnique({
      where: { id: groupId },
      include: { orders: { where: { deletedAt: null } } },
    });
    if (!g || g.userId !== userId) throw Errors.orderNotFound();
    if (g.status !== 1) throw Errors.orderStatus();
    const subs = g.orders || [];
    // 组内任一子单已付款/已完成 → 不能整组取消（只能走退款）
    if (subs.some((s: any) => s.status !== 1)) throw Errors.paramInvalid('组合单已付款，不能取消；如需退款请联系店主');
    // 组置取消
    const r = await (this.prisma as any).orderGroup.updateMany({ where: { id: g.id, status: 1 }, data: { status: 10 } });
    if (r.count !== 1) throw Errors.orderStatus();
    // 各子单取消 + 回补副作用
    for (const s of subs) {
      try {
        const cancelItems = await (this.prisma as any).orderItem.findMany({ where: { orderId: s.id }, select: { productId: true, qty: true } });
        await this.releaseUnpaidSideEffects(s, cancelItems, 'cancel-restore');
        await (this.prisma as any).order.update({ where: { id: s.id }, data: { status: 10, cancelledAt: new Date() } });
      } catch (e: any) {
        logger.error({ orderId: s.id, err: e?.message || e }, 'group-cancel sub-failed');
      }
    }
    // 退券（整组退）。归属校验：只归还仍绑定本组第一张子单的券，防与用户新单并发占用串单
    if (g.couponId) {
      try {
        const firstSub = await (this.prisma as any).order.findFirst({
          where: { groupId: g.id },
          orderBy: { id: 'asc' },
          select: { id: true },
        });
        const where: any = { id: g.couponId, userId, status: 2 };
        if (firstSub) where.usedOrderId = firstSub.id;
        await (this.prisma as any).userCoupon.updateMany({
          where,
          data: { status: 1, usedAt: null, usedOrderId: null },
        });
      } catch (e: any) {
        logger.error({ groupId, err: e?.message || e }, 'group-cancel coupon-restore-failed');
      }
    }
    return { ok: true };
  }

  /** 定时任务：超时未付(>15min)的混合组 → 整组取消（子单回补 + 退券）。
   *  组子单不交给单订单超时任务逐个取消（见 job.service），统一按组一次性处理；
   *  组置取消后若仍收到付款回调，由 payment.refundCancelledGroup 整组原路退款兜底，不静默落袋。 */
  async autoCancelExpiredGroups(): Promise<number> {
    const cutoff = new Date(Date.now() - 15 * 60 * 1000);
    const groups = await (this.prisma as any).orderGroup.findMany({
      where: { status: 1, createdAt: { lt: cutoff } },
    });
    let done = 0;
    for (const g of groups) {
      // 组内已有付款/完成子单 → 不能整组取消（走退款范畴）
      const paidSub = await (this.prisma as any).order.count({ where: { groupId: g.id, status: { not: 1 } } });
      if (paidSub > 0) continue;
      try {
        await this.cancelGroup(g.userId, g.id, 'timeout');
        done += 1;
      } catch (e: any) {
        // 竞态窗口内刚被支付（cancelGroup 内部 status!==1 抛错）：交给支付回调正常激活，非异常
        const msg: string = e?.message || '';
        if (msg.includes('已付款') || msg.includes('状态')) continue;
        logger.error({ groupId: g.id, err: msg }, 'group-expire cancel failed');
      }
    }
    return done;
  }

  async changeStatus(userId: number, id: number, newStatus: number, note?: string) {
    const order = await (this.prisma as any).order.findUnique({ where: { id } });
    if (!order) throw Errors.orderNotFound();
    await this.isOwnerOrAdmin(userId, order.shopId);
    const allowed: Record<number, number[]> = {
      2: [8],
    };
    if (!allowed[order.status] || !allowed[order.status].includes(newStatus)) throw Errors.orderStatus();
    await (this.prisma as any).$transaction([
      (this.prisma as any).order.update({ where: { id: order.id }, data: { status: newStatus, completedAt: newStatus === 8 ? new Date() : undefined } }),
      (this.prisma as any).orderStatusLog.create({
        data: { orderId: order.id, fromStatus: order.status, toStatus: newStatus, operatorType: 3, operatorId: userId, note },
      }),
    ]);
    if (newStatus === 8) this.queue.enqueueNotify({ type: 'order-completed', orderId: order.id });
    return { ok: true };
  }

  /** 打烊后：当天现做单（无预约商品）自动已完成。预约单要店主点完成。 */
  async completeMadeNowAtClose() {
    const shops = await (this.prisma as any).shop.findMany({ where: { status: 1 } });
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const ymd = beijingYmd(now);
    const dateStr = `${ymd.year}-${String(ymd.month).padStart(2, '0')}-${String(ymd.day).padStart(2, '0')}`;
    const todayStart = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day));
    let n = 0;
    for (const shop of shops) {
      const m = String(shop.pickupEnd || '').match(/(\d{2}):(\d{2})/);
      const closeMin = m ? Number(m[1]) * 60 + Number(m[2]) : 20 * 60;
      if (nowMin < closeMin) continue;
      const key = `order:autoclose:${shop.id}:${dateStr}`;
      const nx = await this.redis.raw.set(key, '1', 'EX', 36 * 3600, 'NX');
      if (!nx) continue;
      const orders = await (this.prisma as any).order.findMany({
        where: { shopId: shop.id, pickupDate: todayStart, status: 2 },
        include: { items: { select: { productId: true } } },
      });
      for (const o of orders) {
        const pids = [...new Set((o.items || []).map((it: any) => it.productId).filter(Boolean))];
        if (!pids.length) continue;
        const prods = await (this.prisma as any).product.findMany({
          where: { id: { in: pids } },
          select: { categoryRel: { select: { preorder: true } } },
        });
        if (prods.some((p: any) => p.categoryRel?.preorder === 1)) continue;
        await (this.prisma as any).$transaction([
          (this.prisma as any).order.update({ where: { id: o.id }, data: { status: 8, completedAt: new Date() } }),
          (this.prisma as any).orderStatusLog.create({
            data: { orderId: o.id, fromStatus: o.status, toStatus: 8, operatorType: 1, note: '打烊自动完成（现做）' },
          }),
        ]);
        this.queue.enqueueNotify({ type: 'order-completed', orderId: o.id });
        n += 1;
      }
    }
    return n;
  }
}