// 下单域：试算（preview/previewGroup）、创建（create/createGroup）及其专属校验。
// 从 order.service.ts 拆出（P1 重构：只搬家不改逻辑）。共享工具在 order.helpers.ts。

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { QueueService } from '../../common/queue/queue.service';
import { DeliveryService } from '../delivery/delivery.service';
import { MaterialService } from '../material/material.service';
import { StockService } from '../stock/stock.service';
import { SERVE } from '../../common/utils/serve';
import { genOrderNo, genGroupNo, pickupCodeOnPay } from '../../common/utils/id';
import { aesDecrypt, maskPhone } from '../../common/utils/crypto';
import { Errors } from '../../common/utils/business';
import { beijingNowParts } from '../../common/utils/beijing-time';
import { getLogger } from '../../common/logger/logger';
import {
  utcDate, isPreorderProduct, resolveServeType, toTime, hhmmToMin, minToHHmm, fmtHHmm,
} from './order.helpers';
import { MembershipService } from '../membership/membership.service';

const logger = getLogger('Order');

@Injectable()
export class OrderCreateService {
  constructor(
    private prisma: PrismaService,
    private queue: QueueService,
    private delivery: DeliveryService,
    private material: MaterialService,
    private stock: StockService,
    private membership: MembershipService,
  ) {}

  private utcDate(dateStr: string): Date {
    return utcDate(dateStr);
  }

  private isPreorderProduct(p: any): boolean {
    return isPreorderProduct(p);
  }

  private async assertShopBookable(shop: any, dateStr: string) {
    if (!shop || shop.status !== 1) throw Errors.capacityClosed();
    const daily = await this.prisma.shopCapacityDaily.findUnique({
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
    const catIds: number[] = [...new Set<number>((dto.items || []).map((it: any) => Number(it?.productId)))];
    if (!catIds.length) return;
    const prods = await this.prisma.product.findMany({
      where: { id: { in: catIds } },
      select: { id: true, categoryId: true },
    });
    const catIdSet = [...new Set(prods.map((p: any) => p.categoryId).filter(Boolean))];
    if (!catIdSet.length) return;
    const cats = await this.prisma.category.findMany({
      where: { id: { in: catIdSet } },
      select: { id: true, name: true, weekday: true },
    });
    const weekdayName = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][wd];
    const byId = new Map(cats.map((c) => [c.id, c]));
    for (const p of prods) {
      const c = byId.get(p.categoryId);
      if (c && c.weekday != null && c.weekday !== wd) {
        // 报错要告诉顾客“该甜品只在星期几卖”，不能把分类名当星期展示（旧文案“只在{c.name}供应”）
        const wantName = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][Number(c.weekday)] ?? '指定日';
        throw Errors.paramInvalid(`「${c.name}」只在${wantName}供应，今天${weekdayName}买不了哦`);
      }
    }
  }

  // 最早可开始的“绝对分钟”（从今天 0 点起算，可跨天到 1440+）。
  // = now + 需提前小时数；若落在当天打烊后，推到下一个营业日开始时刻。
  private earliestAbsMin(now: Date, maxBookHours: number, openMin: number, closeMin: number): number {
    // 北京口径取当前分钟（进程 TZ 可能是 UTC，本地 getHours 会差 8 小时）
    const abs = beijingNowParts(now).minuteOfDay + maxBookHours * 60;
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
    const todayStr = beijingNowParts(now).dateStr;
    if (kinds.hasInstant && dateStr) {
      if (dateStr !== todayStr) throw Errors.paramInvalid('现做商品仅支持当天取餐');
    }
    // 预定类（蛋糕等）：日期级门槛与“是否选时段”无关——最早只能约明天起（截单/时段窗口在下方细校验）
    if (kinds.hasPreorder && dateStr) {
      if (dateStr <= todayStr) throw Errors.paramInvalid('蛋糕等预约商品需提前预订，最早明天可取');
    }
    const start = dto.pickupTimeStart;
    if (!start) return; // 没选时段，跳过时段窗口校验
    if (!dto.pickupDate) throw Errors.paramInvalid('缺少取餐日期');
    // 营业时间可能以 HH:mm 或 ISO 时间串（1970-01-01T10:00:00.000Z）形式出现，统一取 HH:mm
    const openRaw = fmtHHmm(shop?.pickupStart) || '10:00';
    const closeRaw = fmtHHmm(shop?.pickupEnd) || '20:00';
    const openMin = hhmmToMin(openRaw);
    const closeMin = hhmmToMin(closeRaw);
    const chosenMin = hhmmToMin(start);
    if (chosenMin < openMin || chosenMin > closeMin) {
      throw Errors.paramInvalid('请选择营业时间内的取餐时段');
    }
    const [yy, mo, dd] = dateStr.split('-').map(Number);
    // 日差按北京日历算：今天北京 0 点的 UTC 时刻 vs 所选日期 0 点（DATE 列/日历日均用 UTC 口径）
    const p = beijingNowParts(now);
    const todayStart = new Date(Date.UTC(p.year, p.month - 1, p.day));
    const chosenDayStart = new Date(Date.UTC(yy, mo - 1, dd));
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
      const nowMin = beijingNowParts(now).minuteOfDay;
      const startDay = nowMin < closeMin ? 1 : 2;
      earliest = Math.max(earliest, startDay * 1440 + openMin);
    }
    if (earliest >= 0 && chosenAbs < earliest) {
      const eDay = Math.floor(earliest / 1440);
      const eTod = Math.max(earliest % 1440, openMin);
      const when = eDay === 0 ? '今天' : eDay === 1 ? '明天' : `${eDay} 天后`;
      throw Errors.paramInvalid(`该时段太赶啦，最早 ${when} ${minToHHmm(eTod)} 起可取`);
    }
  }

  private toTime(s: string): Date {
    return toTime(s);
  }

  async preview(userId: number, dto: any) {
    const shop = await this.prisma.shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    const now = new Date();
    // 消费方式归一（serveType 缺失时按 deliveryType 推断，见 resolveServeType）
    dto.serveType = resolveServeType(dto);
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
    for (const it of dto.items) {
      const p = await this.prisma.product.findUnique({
        where: { id: it.productId },
        include: { categoryRel: { select: { preorder: true, id: true, parentId: true } } },
      });
      if (!p || !p.isActive) throw Errors.productOff();
      if (p.contactOnly === 1) throw Errors.paramInvalid('该商品仅联系定制，请直接联系店主，不支持在线下单');
      if (this.isPreorderProduct(p)) hasPreorder = true;
      else hasInstant = true;
      let unitPrice = p.basePrice;
      if (p.specType === 2 && p.specConfig && it.specName) {
        const specs = p.specConfig as Array<{ name?: string; price?: number; desc?: string }>;
        const spec = specs.find((s) => s.name === it.specName);
        if (spec) unitPrice = spec.price;
      }
      const subtotal = unitPrice * it.qty;
      totalAmount += subtotal;
      items.push({ ...it, product: p, unitPrice, subtotal });
    }
    // 可选：预留时段是否可做（堂食不选时间；自取/外卖若传了时段，校验是否早于最早可做时刻）
    this.assertSlotEligible(shop, dto, { hasInstant, hasPreorder }, new Date());
    let deliveryFee = 0;
    if (dto.deliveryType === 2) {
      // 配送范围校验 + 运费按实际距离计算（店铺配置了范围才校验）
      if (!dto.addressId) throw Errors.paramInvalid('请选择收货地址');
      const addr = await this.prisma.address.findFirst({ where: { id: dto.addressId, userId } });
      if (!addr) throw Errors.paramInvalid('地址无效');
      const calc = await this.delivery.calc({
        shopId: dto.shopId,
        longitude: Number(addr.longitude),
        latitude: Number(addr.latitude),
      });
      deliveryFee = calc.deliveryFee;
      if (shop.minDeliveryAmount && totalAmount < shop.minDeliveryAmount) {
        throw Errors.paramInvalid(`未满起送价 ¥${(shop.minDeliveryAmount / 100).toFixed(0)}`);
      }
    }
    const quoted = await this.membership.quote(userId, { totalAmount, freightAmount: deliveryFee, couponId: dto.couponId || null, usePoints: dto.usePoints });
    const discountAmount = quoted.discountAmount || 0;
    const finalAmount = Math.max(0, totalAmount + deliveryFee - discountAmount);
    return { totalAmount, freightAmount: deliveryFee, discountAmount, finalAmount, breakdown: quoted.breakdown, couponId: quoted.couponId, needPoints: quoted.needPoints };
  }

  /** 混合单试算（只读不建单）：与 createGroup 同口径拆组，逐子单试算运费/金额/校验，
   *  返回运费合计、各子单小计、整组应收；某子单不足起送价等失败原因直接返回，供前端提前拦截。 */
  async previewGroup(userId: number, dto: any) {
    const items = (dto?.items || []).filter((it: any) => it && Number(it.productId) > 0);
    if (items.length < 2) throw Errors.paramInvalid('混合单至少需要两件不同交付时间的商品');
    const now = new Date();
    const todayStr = beijingNowParts(now).dateStr;
    const defaultDate = dto.pickupDate || todayStr;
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
      // 同一交付时 → 普通单，走单单试算
      const r = await this.preview(userId, dto);
      return { mixed: false, totalAmount: r.totalAmount, freightAmount: r.freightAmount, discountAmount: r.discountAmount, finalAmount: r.finalAmount, subs: [] };
    }
    const subs: any[] = [];
    let totalAmount = 0;
    let freightAmount = 0;
    for (const [k, gItems] of groups) {
      const [date, ts, te] = k.split('|');
      const subDto: any = {
        ...dto,
        items: gItems,
        pickupDate: date || defaultDate,
        pickupTimeStart: ts || dto.pickupTimeStart,
        pickupTimeEnd: te || dto.pickupTimeEnd,
      };
      try {
        const r = await this.preview(userId, subDto);
        subs.push({ pickupDate: subDto.pickupDate, pickupTimeStart: subDto.pickupTimeStart || '', totalAmount: r.totalAmount, freightAmount: r.freightAmount, finalAmount: r.finalAmount, ok: true, message: '' });
        totalAmount += r.totalAmount;
        freightAmount += r.freightAmount;
      } catch (e: any) {
        subs.push({ pickupDate: subDto.pickupDate, pickupTimeStart: subDto.pickupTimeStart || '', totalAmount: 0, freightAmount: 0, finalAmount: 0, ok: false, message: e?.message || '试算失败' });
      }
    }
    const failed = subs.filter((s) => !s.ok);
    return {
      mixed: true,
      subCount: subs.length,
      totalAmount,
      freightAmount,
      discountAmount: 0,
      finalAmount: Math.max(0, totalAmount + freightAmount),
      subs,
      ok: failed.length === 0,
      message: failed.length ? failed.map((f) => f.message).join('；') : '',
    };
  }

  /** 混合下单（一次付、系统自动拆单）：请求里 items 分属多个交付日(如咖啡今天+蛋糕周六)时，
   * 按“交付日+起始时段”把 items 拆成多张独立订单（各自时间/状态/扣料），
   * 再建一个合并支付组 OrderGroup（微信只付组号一次）。
   * 组内每张子单继续走既有的单订单模型——工作台/扣料/状态机零改动。
   */
  async createGroup(userId: number, dto: any, deps: { cancelSubForRollback: (orderId: number) => Promise<void>; activateGroupAsPaid: (groupId: number, payMethod: number, tradeNo: string | null) => Promise<void> }) {
    // 混合单仅面向顾客自助：不走收银台(paidByAdmin)，收银台保持店主拆单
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

    // 逐组建子单（复用既有 create 的完整校验/扣库存/建单）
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
        };
        // 组内子单静默建单：不逐单发“新订单”订阅消息（避免混合单拆 N 单轰炸），组建成后统一通知一次
        // skipMembership：组级报价占用一次（下方），子单只走原价路径，禁止重复占用（合同 2）
        const sub = await this.create(userId, subDto, { silentCreate: true, skipMembership: true });
        created.push(sub);
      }
    } catch (e) {
      // 某组失败：把已建成的子单全部作废回滚（防“付一半留一半”）
      for (const c of created) {
        try {
          await deps.cancelSubForRollback(c.orderId);
        } catch (e2: any) {
          logger.error({ orderId: c.orderId, err: e2?.message || e2 }, 'group-rollback cancel-failed');
        }
      }
      throw e;
    }

    // 建合并支付组：一次付、组内子单各自激活。组级报价：按组商品额跑一次会员报价，占用挂组（合同 2/5）
    const groupGoods = created.reduce((s: number, c: any) => s + (c.totalAmount || 0), 0);
    const groupFreight = created.reduce((s: number, c: any) => s + (c.freightAmount || 0), 0);
    const gQuote = await this.membership.quote(userId, { totalAmount: groupGoods, freightAmount: groupFreight, couponId: dto.couponId || null, usePoints: dto.usePoints });
    const groupDiscount = gQuote.discountAmount || 0;
    const groupFinal = Math.max(0, groupGoods + groupFreight - groupDiscount);
    let group: any;
    try {
    group = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const g = await tx.orderGroup.create({
        data: {
          groupNo: genGroupNo(),
          userId,
          shopId: dto.shopId,
          status: 1,
          deliveryType: dto.deliveryType || 1,
          serveType: dto.serveType || 2,
          goodsAmount: groupGoods,
          freightAmount: groupFreight,
          discountAmount: groupDiscount,
          usedPoints: gQuote.needPoints || 0,
          usedCouponId: gQuote.couponId || null,
          memberDiscount: groupDiscount,
          finalAmount: groupFinal,
        },
      });
      // 组级占用（积分/券）：失败回滚建组
      await this.membership.occupyInTx(
        tx,
        userId,
        { groupId: g.id },
        { discountAmount: groupDiscount, breakdown: gQuote.breakdown, couponId: gQuote.couponId, needPoints: gQuote.needPoints },
      );
      // 回填组到各子单，并按子单商品额比例摊销优惠（余数给金额最大的子单）
      let allocated = 0;
      const sorted = [...created].sort((a: any, b: any) => (b.totalAmount || 0) - (a.totalAmount || 0));
      for (let i = 0; i < sorted.length; i++) {
        const sub = sorted[i];
        const isLast = i === sorted.length - 1;
        const share = isLast
          ? groupDiscount - allocated
          : Math.floor((groupDiscount * (sub.totalAmount || 0)) / Math.max(1, groupGoods));
        allocated += isLast ? 0 : share;
        await tx.order.updateMany({
          where: { id: sub.orderId },
          data: {
            groupId: g.id,
            discountAmount: share,
            memberDiscount: share,
            finalAmount: Math.max(0, (sub.totalAmount || 0) + (sub.freightAmount || 0) - share),
          },
        });
      }
      return g;
    });

    // 0 元混合单：直接视为已支付——激活组+全部子单，否则卡死在待付款
    if (group.finalAmount === 0) {
      await deps.activateGroupAsPaid(group.id, 0, null);
    }
    // 组建成后：统一发一次“新订单”通知（用第一张子单，避免拆 N 单逐个轰炸）
    if (created.length) {
      this.queue.enqueueNotify({ type: 'order-created', orderId: created[0].orderId });
    }
    } catch (e) {
      // 建组事务失败：作废已建子单，防孤儿单残留
      for (const c of created) {
        try {
          await deps.cancelSubForRollback(c.orderId);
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
      orders: created.map((c: any) => ({ orderId: c.orderId, orderNo: c.orderNo })),
      payParams: null,
    };
  }

  async create(userId: number, dto: any, opts?: { paidByAdmin?: boolean; customerId?: number; silentCreate?: boolean; holdUnpaid?: boolean; skipMembership?: boolean }) {
    const prev = await this.preview(userId, dto);
    // 组合单：子单不重复跑报价占用（组级一次，见 createGroup），优惠由组级摊销写入
    if (opts?.skipMembership) {
      prev.discountAmount = 0; prev.breakdown = null; prev.couponId = null; prev.needPoints = 0; prev.finalAmount = prev.totalAmount + prev.freightAmount;
    }
    const shop = await this.prisma.shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    const paidByAdmin = !!opts?.paidByAdmin;
    // 收银台“顾客代点单”：管理员指定目标顾客时，现金单挂该顾客名下（否则挂店主，当散客）
    const customerId = opts?.customerId ?? null;
    // 消费方式：下单即定格（堂食/打包/外卖），后续扣包装与展示都按它
    const serveType = resolveServeType(dto);
    // 收银台“顾客代点单”：指定了顾客 → 整单挂到该顾客名下；否则现金单挂店主当散客
    if (customerId) userId = customerId;

    // 会员=手机号：顾客自助下单前必须已绑手机号（散客收银台代下单不受限）。
    // 未绑 → 明确提示引导授权，避免产生“无身份可寻”的孤儿订单资产。
    if (!paidByAdmin) {
      const buyer = await this.prisma.user.findUnique({ where: { id: userId }, select: { phoneEncrypted: true, role: true } });
      if (!buyer?.phoneEncrypted && buyer?.role !== 2) {
        throw Errors.phoneNotAuth();
      }
    }

    const [y, m, d] = dto.pickupDate.split('-').map(Number);
    // @db.Date 按 UTC 存储：用 UTC 构造，否则 +8 时区会把日期提前一天
    const pickDate = new Date(Date.UTC(y, m - 1, d));
    const orderItems: any[] = [];
    // 需扣固定库存的商品清单：预检阶段只做校验与算价，扣减放进下方 P0 单事务（与建单同事务，原子）
    const stockItems: { productId: number; qty: number }[] = [];
    // 收银台（paidByAdmin）禁现做+预约混单：单级一个取餐时间表达不了两种交付节奏。顾客自助单不拦。
    let _hasInstant = false;
    let _hasPreorder = false;
    for (const it of dto.items) {
      // 带 categoryRel：isPreorderProduct 依赖小分类 preorder 能力，不带会恒判 false，混单拦截形同虚设
      const p = await this.prisma.product.findUnique({
        where: { id: it.productId },
        include: { categoryRel: { select: { preorder: true } } },
      });
      if (!p || !p.isActive) throw Errors.productOff(); // 事务前预检：尚无任何库存扣减，无需回补
      if (this.isPreorderProduct(p)) _hasPreorder = true;
      else _hasInstant = true;
      // 单价服务端重算（不信任前端传值）：多规格取规格价，否则基础价
      let unitPrice = p.basePrice;
      if (p.specType === 2 && p.specConfig && it.specName) {
        const spec = (p.specConfig as Array<{ name?: string; price?: number; desc?: string }>).find((s) => s.name === it.specName);
        if (spec) unitPrice = spec.price;
      }
      const subtotal = unitPrice * it.qty;
      // 固定库存商品：记入扣减清单，下方事务内统一原子扣减（stock=NULL 的预约类商品不限量，不扣）
      if (p.stock !== null && p.stock !== undefined) {
        stockItems.push({ productId: p.id, qty: it.qty });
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
    // 收银台混单拦截：事务前预检（尚未扣任何库存），违反直接拒、不产生半截单
    if (paidByAdmin && _hasInstant && _hasPreorder) {
      throw Errors.paramInvalid('收银台需将现做与需预订的商品分开下单（蛋糕请另开一单，选好预约日期）');
    }

    let addressSnapshot = null;
    if (dto.deliveryType === 2 && dto.addressId) {
      const addr = await this.prisma.address.findFirst({
        where: { id: dto.addressId, userId },
      });
      if (!addr) throw Errors.paramInvalid('地址无效'); // 事务前预检：尚无任何库存扣减
      addressSnapshot = { ...addr, phone: maskPhone(aesDecrypt(addr.phoneEncrypted)) };
    }

    // P0 单事务：扣库存 + 建单 + 写状态日志 同一事务，要么全成要么全不算。
    // 旧实现「先独立事务扣库存、失败再应用层补偿」在补偿也失败时会静默泄漏库存——补偿层已整层删除。
    // 扣减按 productId 排序：并发事务以相同顺序拿行锁，避免多商品交叉加锁造成死锁
    stockItems.sort((a, b) => a.productId - b.productId);
    const order = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // ① 逐个原子扣减固定库存（条件更新防并发超卖；不足/并发已被扣到不足 → 抛错回滚整个事务）
      for (const si of stockItems) {
        const ok = await this.stock.deductInTx(tx, si.productId, si.qty, 'order-deduct');
        if (!ok) throw Errors.stockLow();
      }
      // ② 建订单 + 明细 + 状态日志（任一失败自动回滚，已扣库存同步归还）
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
          totalAmount: prev.totalAmount,
          freightAmount: prev.freightAmount,
          discountAmount: prev.discountAmount,
          usedPoints: prev.needPoints || 0,
          usedCouponId: prev.couponId || null,
          memberDiscount: prev.discountAmount,
          finalAmount: prev.finalAmount,
          notes: dto.notes,
          items: { create: orderItems },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      // ③ 会员报价占用（积分/券）：与扣库存同事务，失败回滚整单；散客零占用直接跳过
      await this.membership.occupyInTx(
        tx,
        userId,
        { orderId: o.id },
        { discountAmount: prev.discountAmount, breakdown: prev.breakdown, couponId: prev.couponId, needPoints: prev.needPoints },
      );
      // 收银台挂单（先打印后收款）：打标记，供超时取消任务豁免 + 确认收款时校验来源
      const createNote = paidByAdmin && opts?.holdUnpaid ? 'admin-cash-hold' : 'create';
      await tx.orderStatusLog.create({
        data: { orderId: o.id, toStatus: 1, operatorType: 2, operatorId: userId, note: createNote },
      });
      return o;
    });

    // 收银台挂单：订单保持待付款（库存已扣，小票可打），店主在订单详情点「确认收款」后置为已付款
    if (paidByAdmin && opts?.holdUnpaid) {
      // 不做任何置为已付款的动作（含 0 元单），等确认收款统一处理
    } else if (prev.finalAmount === 0) {
    // 0 元订单：直接视为已支付并生成取货码
      const u = await this.prisma.order.updateMany({
        where: { id: order.id, status: 1 },
        data: { status: 2, payTime: new Date(), paidAmount: 0, payMethod: 0, pickupCode: pickupCodeOnPay(dto.deliveryType) },
      });
      if (u.count === 1) {
        await this.prisma.orderStatusLog.create({
          data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 2, operatorId: userId, note: 'free-order' },
        });
        // 0元单直接视为已支付，同步扣耗材（幂等）
        try {
          await this.material.deductForOrder(order.id);
        } catch (e: any) {
          logger.error({ orderId: order.id, err: e?.message || e }, 'material.deductForOrder');
        }
        this.queue.enqueueNotify({ type: 'order-paid', orderId: order.id });
        await this.membership.emitPaid({ orderId: order.id });
      }
    } else if (paidByAdmin) {
      // 管理员替到店顾客下单（非挂单模式）：顾客已扫码/现金付款，直接置为已付款并出取货码。
      // 仅留记录：不走微信支付回调。
      const u = await this.prisma.order.updateMany({
        where: { id: order.id, status: 1 },
        data: { status: 2, payTime: new Date(), paidAmount: prev.finalAmount, payMethod: 9, pickupCode: pickupCodeOnPay(dto.deliveryType) },
      });
      if (u.count === 1) {
        await this.prisma.orderStatusLog.create({
          data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 3, operatorId: userId, note: 'admin-cash-order' },
        });
        // 现金单即付即出，同步扣耗材（幂等）
        try {
          await this.material.deductForOrder(order.id);
        } catch (e: any) {
          logger.error({ orderId: order.id, err: e?.message || e }, 'material.deductForOrder');
        }
        await this.membership.emitPaid({ orderId: order.id });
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
      payParams: null,
    };
  }
}
