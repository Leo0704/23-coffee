// 下单域：试算（preview/previewGroup）、创建（create/createGroup）及其专属校验。
// 从 order.service.ts 拆出（P1 重构：只搬家不改逻辑）。共享工具在 order.helpers.ts。

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { QueueService } from '../../common/queue/queue.service';
import { BizError, ErrorCode } from '../../common';
import { DeliveryService } from '../delivery/delivery.service';
import { MaterialService } from '../material/material.service';
import { StockService } from '../stock/stock.service';
import { MembershipService } from '../membership/membership.service';
import { SERVE } from '../../common/utils/serve';
import { freeCupUnitDiscount, priceMemberOrder } from '../membership/membership.pricing';
import { normalizeTableNo } from '../../common/utils/dine';
import { genOrderNo, genGroupNo, pickupCodeOnPay } from '../../common/utils/id';
import { aesDecrypt, maskPhone } from '../../common/utils/crypto';
import { beijingNowParts } from '../../common/utils/beijing-time';
import { getLogger } from '../../common/logger/logger';
import {
  utcDate, isPreorderProduct, resolveServeType, toTime, hhmmToMin, minToHHmm, fmtHHmm,
} from './order.helpers';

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

  /** 冰热归一：把前端传的 temp 收敛成商品实际能卖的温度。
   *  商品的 tempOption：0=不分冰热 1=只有冰 2=冰/热都有 3=只有热。
   *  扣料按 temp 分组（冰款可能多扣奶），所以脏值必须在建单前挡掉。 */
  private resolveTemp(p: any, tempIn?: any): { temp: number } {
    const opt = Number(p?.tempOption) || 0;
    const raw = Number(tempIn);
    const t = Number.isFinite(raw) ? Math.trunc(raw) : 0;
    if (![0, 1, 2].includes(t)) throw new BizError(ErrorCode.VALIDATION_ERROR, '冰热参数不合法，请刷新后重试');
    if (opt === 0) {
      if (t === 1 || t === 2) throw new BizError(ErrorCode.VALIDATION_ERROR, '该商品不支持选择冰热，请刷新后重试');
      return { temp: 0 };
    }
    if (opt === 1) {
      if (t === 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '该商品只有冰的，请刷新后重试');
      return { temp: 2 }; // 只有冰：不信任前端，强制记冰
    }
    if (opt === 3) {
      if (t === 2) throw new BizError(ErrorCode.VALIDATION_ERROR, '该商品只有热的，请刷新后重试');
      return { temp: 1 }; // 只有热：强制记热
    }
    if (t === 1) return { temp: 1 };
    return { temp: 2 }; // t=2 或未传（老客户端按冰，与上线前一致）
  }

  /** 豆子归一：商品开了「可选豆子」才要求选，否则记 0。
   *  只有重真的配了两个名字才算可选；只配一个就不让选（免得客人面对一个选项）。 */
  private resolveBean(p: any, shop: any, beanIn?: any): { bean: number; beanName: string | null; beanExtra: number } {
    const b1 = String(shop?.bean1Name || '').trim();
    const b2 = String(shop?.bean2Name || '').trim();
    const canPick = Number(p?.beanOption) === 1 && !!b1 && !!b2;
    if (!canPick) {
      if (Number(beanIn) === 1 || Number(beanIn) === 2) {
        throw new BizError(ErrorCode.VALIDATION_ERROR, '该商品不能选豆子，请刷新后重试');
      }
      return { bean: 0, beanName: null, beanExtra: 0 };
    }
    const n = Number(beanIn);
    if (n === 2) return { bean: 2, beanName: b2, beanExtra: Number(shop?.bean2Extra) || 0 };
    if (n === 1 || !Number.isFinite(n) || n === 0) return { bean: 1, beanName: b1, beanExtra: Number(shop?.bean1Extra) || 0 };
    throw new BizError(ErrorCode.VALIDATION_ERROR, '豆子参数不合法，请刷新后重试');
  }

  /** 单价重算（不信任前端）：统一杯型商品 = 基础价 + 大杯加价；其余走自定义规格；最后加豆子差价。 */
  private calcUnitPrice(p: any, shop: any, it: any, beanExtra: number): number {
    let unitPrice = p.basePrice;
    if (Number(p.cupSize) === 1 && it.specName) {
      // 统一杯型：只认标准杯/大杯，大杯按店铺统一加价（店铺没填加价就不算大杯）
      if (it.specName === '大杯') unitPrice = p.basePrice + (Number(shop?.largeCupExtra) || 0);
    } else if (p.specType === 2 && p.specConfig && it.specName) {
      const specs = p.specConfig as Array<{ name?: string; price?: number; desc?: string }>;
      const spec = specs.find((s) => s.name === it.specName);
      if (spec) unitPrice = spec.price;
    }
    return unitPrice + beanExtra;
  }

  private async assertShopBookable(shop: any, dateStr: string) {
    if (!shop || shop.status !== 1) throw new BizError(ErrorCode.CAPACITY_CLOSED);
    const daily = await this.prisma.shopCapacityDaily.findUnique({
      where: { shopId_date: { shopId: shop.id, date: this.utcDate(dateStr) } },
    });
    if (daily?.closed || daily?.maxCapacity === 0) throw new BizError(ErrorCode.CAPACITY_CLOSED);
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
        throw new BizError(ErrorCode.VALIDATION_ERROR, `「${c.name}」只在${wantName}供应，今天${weekdayName}买不了哦`);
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
      if (dateStr !== todayStr) throw new BizError(ErrorCode.VALIDATION_ERROR, '现做商品仅支持当天取餐');
    }
    // 预定类（蛋糕等）：日期级门槛与“是否选时段”无关——最早只能约明天起（截单/时段窗口在下方细校验）
    if (kinds.hasPreorder && dateStr) {
      if (dateStr <= todayStr) throw new BizError(ErrorCode.VALIDATION_ERROR, '蛋糕等预约商品需提前预订，最早明天可取');
    }
    const start = dto.pickupTimeStart;
    if (!start) return;
    if (!dto.pickupDate) throw new BizError(ErrorCode.VALIDATION_ERROR, '缺少取餐日期');
    // 营业时间可能以 HH:mm 或 ISO 时间串（1970-01-01T10:00:00.000Z）形式出现，统一取 HH:mm
    const openRaw = fmtHHmm(shop?.pickupStart) || '10:00';
    const closeRaw = fmtHHmm(shop?.pickupEnd) || '20:00';
    const openMin = hhmmToMin(openRaw);
    const closeMin = hhmmToMin(closeRaw);
    const chosenMin = hhmmToMin(start);
    if (chosenMin < openMin || chosenMin > closeMin) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '请选择营业时间内的取餐时段');
    }
    const [yy, mo, dd] = dateStr.split('-').map(Number);
    // 日差按北京日历算：今天北京 0 点的 UTC 时刻 vs 所选日期 0 点（DATE 列/日历日均用 UTC 口径）
    const p = beijingNowParts(now);
    const todayStart = new Date(Date.UTC(p.year, p.month - 1, p.day));
    const chosenDayStart = new Date(Date.UTC(yy, mo - 1, dd));
    const dayDiff = Math.round((chosenDayStart.getTime() - todayStart.getTime()) / 86400000);
    if (dayDiff < 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '取餐日期不能早于今天');
    if (kinds.hasInstant && dayDiff !== 0) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '现做商品仅支持当天取餐');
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
      throw new BizError(ErrorCode.VALIDATION_ERROR, `该时段太赶啦，最早 ${when} ${minToHHmm(eTod)} 起可取`);
    }
  }

  private toTime(s: string): Date {
    return toTime(s);
  }

  /** 试算（只读算钱，不建单）。
   *  opts.skipMemberBenefits：收银台代散客下单时传 true —— 散客不吃会员权益
   *  （免费杯/每杯立减都不算），否则挂店主名下的现金单会被按店主的会员等级自动减价。
   *  不传 = 原行为（按 userId 的会员身份算）。 */
  async preview(userId: number, dto: any, opts?: { skipMemberBenefits?: boolean }) {
    const shop = await this.prisma.shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw new BizError(ErrorCode.VALIDATION_ERROR, '店铺不存在');
    const now = new Date();
    // 消费方式归一（serveType 缺失时按 deliveryType 推断，见 resolveServeType）
    dto.serveType = resolveServeType(dto);
    // 语义一致性：外卖=配送强绑定，避免“配送但算堂食”或“外卖但没运费”的错账
    if (dto.deliveryType === 2 && dto.serveType !== SERVE.DELIVERY) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '配送单仅支持外卖');
    }
    if (dto.serveType === SERVE.DELIVERY && dto.deliveryType !== 2) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '外卖单必须是配送');
    }
    // 未传日期时（堂食/兼容老客户端）默认"北京历日今天"；自取/外卖由小程序传真实所选日期。
    // 必须用 beijingNowParts 而不是本地时区 getFullYear——服务器 TZ=UTC 时（16:00-24:00 UTC = 北京次日），
    // 本地历日会比北京历日早一天，堂食单会被 assertSlotEligible 误判"不是当天"而拒绝（CI 抓出的真 bug）。
    if (!dto.pickupDate) {
      dto.pickupDate = beijingNowParts(now).dateStr;
    }
    if (!dto.items || !dto.items.length) throw new BizError(ErrorCode.VALIDATION_ERROR, '请先选商品');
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
        include: { categoryRel: { select: { preorder: true, id: true, parentId: true, memberOffEligible: true } } },
      });
      if (!p || !p.isActive) throw new BizError(ErrorCode.PRODUCT_INACTIVE);
      if (p.contactOnly === 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '该商品仅联系定制，请直接联系店主，不支持在线下单');
      // 固定库存商品：库存已为 0 就别让顾客走到支付才失败（真正防超卖仍在建单事务里）
      if (p.stock !== null && p.stock !== undefined && Number(p.stock) <= 0) {
        throw new BizError(ErrorCode.STOCK_INSUFFICIENT, `「${p.name}」今日已售罄，请换一款或明天再来`);
      }
      if (this.isPreorderProduct(p)) hasPreorder = true;
      else hasInstant = true;
      const { temp } = this.resolveTemp(p, it.temp);
      const beanInfo = this.resolveBean(p, shop, it.bean);
      const unitPrice = this.calcUnitPrice(p, shop, it, beanInfo.beanExtra);
      const subtotal = unitPrice * it.qty;
      totalAmount += subtotal;
      items.push({ ...it, product: p, unitPrice, subtotal, temp, ...beanInfo });
    }
    // 可选：预留时段是否可做（堂食不选时间；自取/外卖若传了时段，校验是否早于最早可做时刻）
    this.assertSlotEligible(shop, dto, { hasInstant, hasPreorder }, new Date());
    let deliveryFee = 0;
    if (dto.deliveryType === 2) {
      // 配送范围校验 + 运费按实际距离计算（店铺配置了范围才校验）
      if (!dto.addressId) throw new BizError(ErrorCode.VALIDATION_ERROR, '请选择收货地址');
      const addr = await this.prisma.address.findFirst({ where: { id: dto.addressId, userId } });
      if (!addr) throw new BizError(ErrorCode.VALIDATION_ERROR, '地址无效');
      const calc = await this.delivery.calc({
        shopId: dto.shopId,
        longitude: Number(addr.longitude),
        latitude: Number(addr.latitude),
      });
      deliveryFee = calc.deliveryFee;
      if (shop.minDeliveryAmount && totalAmount < shop.minDeliveryAmount) {
        throw new BizError(ErrorCode.DELIVERY_MIN_AMOUNT_NOT_MET, `未满起送价 ¥${(shop.minDeliveryAmount / 100).toFixed(0)}`);
      }
    }
    const discountAmount = 0; // 优惠只来自会员权益，在下方单独算
    // 会员权益（v4）：免费杯 与 每杯立减**同时生效**，不再互斥——
    //   免费杯抵掉的那一杯不再立减（免都免了，不倒贴），其余杯照减。
    //   每杯立减只作用于「所属大分类参与会员立减」的商品（甜品/蛋糕等可在后台关闭）。
    //   运费永不参与抵扣。
    const memberCfg = await this.membership.getMemberConfig();
    // 收银台散客单：强制非会员，免费杯与立减一律不算（收多少现金，账面就记多少）
    const isMember = opts?.skipMemberBenefits ? false : await this.membership.isMember(userId);
    let freeCupCount = 0;
    let freeCupDiscount = 0;
    let offEligibleCups = 0; // 参与「每杯立减」的杯数
    if (isMember) {
      const available = await this.membership.countFreeCups(userId);
      for (const it of items) {
        if (!it.freeCup) continue;
        if (freeCupCount >= available) throw new BizError(ErrorCode.VALIDATION_ERROR, '免费杯数量不足');
        if (it.product.freeCupEligible !== 1) {
          throw new BizError(ErrorCode.VALIDATION_ERROR, `「${it.product.name}」不支持免费杯，请选带「会员可免」标签的饮品`);
        }
        freeCupCount += 1;
        freeCupDiscount += freeCupUnitDiscount(it.unitPrice, memberCfg.cupCap);
      }
      // 大类开关：商品挂在小分类上，是否参与立减由它的大分类决定（大类没设就默认参与）。
      // 只查一次父分类，避免逐行查库。
      const parentIds = [...new Set(items
        .map((i: any) => Number(i.product.categoryRel?.parentId))
        .filter((n: number) => Number.isInteger(n) && n > 0))];
      const parentCats = parentIds.length
        ? await this.prisma.category.findMany({ where: { id: { in: parentIds } }, select: { id: true, memberOffEligible: true } })
        : [];
      const parentEligible = new Map(parentCats.map((c: any) => [c.id, Number(c.memberOffEligible) !== 0]));
      for (const it of items) {
        const rel: any = it.product.categoryRel;
        // 大分类直挂商品（无小分类）时看它自己；完全没分类的默认参与（不少给顾客优惠）
        const eligible = rel?.parentId
          ? parentEligible.get(Number(rel.parentId)) !== false
          : Number(rel?.memberOffEligible ?? 1) !== 0;
        if (!eligible) continue;
        // 一行可能多杯：免费杯一行只抵 1 杯，剩下几杯照样每杯减
        offEligibleCups += Math.max(0, Math.floor(Number(it.qty) || 0) - (it.freeCup ? 1 : 0));
      }
    }
    const priced = priceMemberOrder({
      isMember,
      goodsCents: totalAmount,
      freightCents: deliveryFee,
      cupCount: freeCupCount,
      cupDiscountCents: freeCupDiscount,
      orderOffCents: memberCfg.off,
      offEligibleCups,
    });
    const memberDiscount = Math.min(priced.discountCents, Math.max(0, totalAmount + deliveryFee - discountAmount));
    const finalAmount = Math.max(0, totalAmount + deliveryFee - discountAmount - memberDiscount);
    return {
      totalAmount,
      freightAmount: deliveryFee,
      discountAmount: discountAmount + memberDiscount,
      finalAmount,
      // 会员权益明细（确认页按这些字段渲染，不再前端自己猜）
      isMember,
      freeCupCount,
      freeCupDiscountCents: priced.cupDiscountCents,
      orderOffAppliedCents: priced.orderOffAppliedCents,
      memberOffCups: offEligibleCups, // 参与每杯立减的杯数（前端展示「N 杯 × ¥2」）
      freeCupsAvailable: isMember ? await this.membership.countFreeCups(userId) : 0,
      memberOrderOffCents: memberCfg.off,
      freeCupCapCents: memberCfg.cupCap,
    };
  }

  /** 混合单试算（只读不建单）：与 createGroup 同口径拆组，逐子单试算运费/金额/校验，
   *  返回运费合计、各子单小计、整组应收；某子单不足起送价等失败原因直接返回，供前端提前拦截。 */
  async previewGroup(userId: number, dto: any) {
    const items = (dto?.items || []).filter((it: any) => it && Number(it.productId) > 0);
    if (items.length < 2) throw new BizError(ErrorCode.VALIDATION_ERROR, '混合单至少需要两件不同交付时间的商品');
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
      return { mixed: false, totalAmount: r.totalAmount, freightAmount: r.freightAmount, discountAmount: r.discountAmount, finalAmount: r.finalAmount, subs: [] as any[] };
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
    // 组级不再额外优惠：各子单的会员权益已在 preview 里算进 finalAmount
    const discountAmount = 0;
    return {
      mixed: true,
      subCount: subs.length,
      totalAmount,
      freightAmount,
      discountAmount,
      finalAmount: Math.max(0, totalAmount + freightAmount - discountAmount),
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
    // 混合单仅面向顾客自助：不走收银台 (paidByAdmin)，收银台保持店主拆单
    const items = (dto?.items || []).filter((it: any) => it && Number(it.productId) > 0);
    if (items.length < 2) throw new BizError(ErrorCode.VALIDATION_ERROR, '混合单至少需要两件不同交付时间的商品');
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
        };
        // 组内子单静默建单：不逐单发“新订单”订阅消息（避免混合单拆 N 单轰炸），组建成后统一通知一次。
        // skipZeroAutoPay：0 元子单不能在 create 里自行置已付款——组里一旦出现「子单已付 / 组仍待付款」，
        //   cancelGroup 要求「组与全部子单都还是待付款」→ 组永远取消不掉；超时任务又因 paidSub>0 整组跳过，
        //   这些子单的库存与免费杯就一直挂着。所以 0 元子单统一由组支付（或 0 元组的 activateGroupAsPaid）
        //   随全组一起激活。
        const sub = await this.create(userId, subDto, { silentCreate: true, skipZeroAutoPay: true });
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

    // 建合并支付组：券优惠按各子单应付额占比分摊（整数分，余数给前几单），保证 Σ子单final = 组final
    let group: any;
    try {
    group = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const totalGoods = created.reduce((s: number, c: any) => s + (c.totalAmount || 0), 0);
      const totalFreight = created.reduce((s: number, c: any) => s + (c.freightAmount || 0), 0);
      const totalFinal = created.reduce((s: number, c: any) => s + (c.finalAmount || 0), 0);
      // 子单已各自算好会员权益，组级不再额外折扣
      const discount = 0;
      // 优惠分摊到各子单（按 finalAmount 占比）：先 floor 均摊，再把余数从第一单起逐单补 1 分，
      // 保证 Σshare=discount 且每单不减成负数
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
      return g;
    });

    } catch (e) {
      // 建组事务失败（尚未提交）：作废已建子单，防孤儿单残留
      for (const c of created) {
        try {
          await deps.cancelSubForRollback(c.orderId);
        } catch (e2: any) {
          logger.error({ orderId: c.orderId, err: e2?.message || e2 }, 'group-tx rollback sub-failed');
        }
      }
      throw e;
    }

    // ↓ 以下两步都在**建组事务已提交之后**，失败时绝不能回滚子单 ——
    //   否则留下「组=待付款 / 子单全作废 / 组级券已占用」的僵尸态：cancelGroup 的守卫要求
    //   「组与全部子单都还是待付款」，子单那条已不满足 → 顾客永远取消不掉、券再也回不来，
    //   连凌晨对账都扫不到（它只扫 status=2 的组）。这里只记日志，保证组与子单状态一致，
    //   顾客至少能自己把这一单取消掉（券随取消退回）。
    try {
      // 0 元混合单（理论不会出现，防御保留）：直接视为已支付——激活组+全部子单，否则卡死在待付款
      if (group.finalAmount === 0) {
        await deps.activateGroupAsPaid(group.id, 0, null);
      }
      // 组建成后：统一发一次「新订单」通知（用第一张子单，避免拆 N 单逐个轰炸）
      if (created.length) {
        // enqueueNotify 自身保证不 reject（队列挂掉时内部自吞并记日志），所以这里可以发完不管
        this.queue.enqueueNotify({ type: 'order-created', orderId: created[0].orderId });
      }
    } catch (e: any) {
      logger.error({ groupId: group.id, err: e?.message || e }, 'group post-commit step failed (group+subs kept consistent)');
    }

    return {
      groupId: group.id,
      groupNo: group.groupNo,
      totalAmount: group.goodsAmount,
      freightAmount: group.freightAmount,
      discountAmount: group.discountAmount,
      finalAmount: group.finalAmount,
      orders: created.map((c: any) => ({ orderId: c.orderId, orderNo: c.orderNo, finalAmount: c.finalAmount })),
      payParams: null as any,
    };
  }

  async create(userId: number, dto: any, opts?: { paidByAdmin?: boolean; customerId?: number; silentCreate?: boolean; holdUnpaid?: boolean; skipZeroAutoPay?: boolean; skipMemberBenefits?: boolean }) {
    const prev = await this.preview(userId, dto, { skipMemberBenefits: !!opts?.skipMemberBenefits });
    const shop = await this.prisma.shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw new BizError(ErrorCode.VALIDATION_ERROR, '店铺不存在');
    const paidByAdmin = !!opts?.paidByAdmin;
    // 收银台“顾客代点单”：管理员指定目标顾客时，现金单挂该顾客名下（否则挂店主，当散客）
    const customerId = opts?.customerId ?? null;
    // 消费方式：下单即定格（堂食/打包/外卖），后续扣包装与展示都按它
    const serveType = resolveServeType(dto);
    // 堂食桌号：只有堂食才有「坐哪桌」。扫桌码带来 → 校验后落库；打包/外卖即使误传也一律忽略，
    // 不报错（老客户端可能把上次选的桌号一起带上，拦下会把正常打包单卡死）。
    const tableNo = serveType === SERVE.DINE ? normalizeTableNo(dto.tableNo, shop.tableCount) : null;    // 收银台“顾客代点单”：指定了顾客 → 整单挂到该顾客名下；否则现金单挂店主当散客
    if (customerId) userId = customerId;

    // 会员=手机号：顾客自助下单前必须已绑手机号（散客收银台代下单不受限）。
    // 未绑 → 明确提示引导授权，避免产生“无身份可寻”的孤儿订单资产。
    if (!paidByAdmin) {
      const buyer = await this.prisma.user.findUnique({ where: { id: userId }, select: { phoneEncrypted: true, role: true } });
      if (!buyer?.phoneEncrypted && buyer?.role !== 2) {
        throw new BizError(ErrorCode.PHONE_VERIFICATION_FAILED);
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
      if (!p || !p.isActive) throw new BizError(ErrorCode.PRODUCT_INACTIVE); // 事务前预检：尚无任何库存扣减，无需回补
      if (this.isPreorderProduct(p)) _hasPreorder = true;
      else _hasInstant = true;
      // 冰热/豆子归一 + 单价重算（大杯加价、豆子加价都在服务端算，不信任前端）
      const { temp } = this.resolveTemp(p, it.temp);
      const beanInfo = this.resolveBean(p, shop, it.bean);
      const unitPrice = this.calcUnitPrice(p, shop, it, beanInfo.beanExtra);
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
        temp,
        bean: beanInfo.bean,
        beanName: beanInfo.beanName,
        qty: it.qty,
        unitPrice,
        subtotal,
      });
    }
    // 收银台混单拦截：事务前预检（尚未扣任何库存），违反直接拒、不产生半截单
    if (paidByAdmin && _hasInstant && _hasPreorder) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '收银台需将现做与需预订的商品分开下单（蛋糕请另开一单，选好预约日期）');
    }

    let addressSnapshot = null;
    if (dto.deliveryType === 2 && dto.addressId) {
      const addr = await this.prisma.address.findFirst({
        where: { id: dto.addressId, userId },
      });
      if (!addr) throw new BizError(ErrorCode.VALIDATION_ERROR, '地址无效'); // 事务前预检：尚无任何库存扣减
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
        if (!ok) throw new BizError(ErrorCode.STOCK_INSUFFICIENT);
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
          tableNo,
          addressSnapshot,
          receiverName: addressSnapshot?.receiver,
          receiverPhoneEncrypted: addressSnapshot?.phoneEncrypted,
          pickupCode: '',
          totalAmount: prev.totalAmount,
          freightAmount: prev.freightAmount,
          discountAmount: prev.discountAmount || 0,
          freeCupCount: prev.freeCupCount ?? 0,
          finalAmount: prev.finalAmount,
          notes: dto.notes,
          items: { create: orderItems },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      // 收银台挂单（先打印后收款）：打标记，供超时取消任务豁免 + 确认收款时校验来源
      const createNote = paidByAdmin && opts?.holdUnpaid ? 'admin-cash-hold' : 'create';
      await tx.orderStatusLog.create({
        data: { orderId: o.id, toStatus: 1, operatorType: 2, operatorId: userId, note: createNote },
      });
      // 会员免费杯：在同一个事务里核销（条件更新 + 数量校验）。
      // 校验失败整个事务回滚，不会出现「单建了但杯没扣 / 杯扣了但单没建」。
      const cupCount = Number(prev.freeCupCount ?? 0);
      if (cupCount > 0) {
        const cups = await tx.freeCup.findMany({
          where: { userId, status: 1 },
          orderBy: { id: 'asc' },
          take: cupCount,
          select: { id: true },
        });
        if (cups.length !== cupCount) throw new BizError(ErrorCode.VALIDATION_ERROR, '免费杯数量不足，请刷新后重试');
        const claimed = await tx.freeCup.updateMany({
          where: { id: { in: cups.map((c) => c.id) }, userId, status: 1 },
          data: { status: 2, usedOrderId: o.id, usedAt: new Date() },
        });
        if (claimed.count !== cupCount) throw new BizError(ErrorCode.VALIDATION_ERROR, '免费杯已被使用，请刷新后重试');
      }
      return o;
    });

    // 收银台挂单：订单保持待付款（库存已扣，小票可打），店主在订单详情点「确认收款」后置为已付款
    if (paidByAdmin && opts?.holdUnpaid) {
      // 不做任何置为已付款的动作（含 0 元单），等确认收款统一处理
    } else if (prev.finalAmount === 0 && !opts?.skipZeroAutoPay) {
    // 0 元订单：直接视为已支付并生成取货码。组合单子单传 skipZeroAutoPay 跳过此分支（保持待付款，随组激活）。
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
        try { await this.membership.onOrderPaid(order.id); } catch (e: any) {
          logger.error({ orderId: order.id, err: e?.message || e }, 'member.onOrderPaid free-order');
        }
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
        try { await this.membership.onOrderPaid(order.id); } catch (e: any) {
          logger.error({ orderId: order.id, err: e?.message || e }, 'member.onOrderPaid admin-cash');
        }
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
      freeCupCount: prev.freeCupCount ?? 0,
      finalAmount: prev.finalAmount,
      payParams: null as any,
    };
  }
}
