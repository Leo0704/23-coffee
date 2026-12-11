// 下单域：试算（preview/previewGroup）、创建（create/createGroup）及其专属校验。
// 从 order.service.ts 拆出（P1 重构：只搬家不改逻辑）。共享工具在 order.helpers.ts。

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { QueueService } from '../../common/queue/queue.service';
import { BizError, ErrorCode } from '../../common';
import { DeliveryService } from '../delivery/delivery.service';
import { StockService } from '../stock/stock.service';
import { MembershipService } from '../membership/membership.service';
import { SERVE } from '../../common/utils/serve';
import { freeCupUnitDiscount, priceMemberOrder } from '../membership/membership.pricing';
import { normalizeTableNo } from '../../common/utils/dine';
import { genOrderNo, genGroupNo } from '../../common/utils/id';
import { aesDecrypt, maskPhone } from '../../common/utils/crypto';
import { beijingNowParts } from '../../common/utils/beijing-time';
import { getLogger } from '../../common/logger/logger';
import {
  utcDate, resolveServeType, toTime, hhmmToMin, minToHHmm, fmtHHmm,
  isWeekdayPreorderOpen, weekdayCutoffHHmm, genUniquePickupCode,
} from './order.helpers';

const logger = getLogger('Order');

@Injectable()
export class OrderCreateService {
  constructor(
    private prisma: PrismaService,
    private queue: QueueService,
    private delivery: DeliveryService,
    private stock: StockService,
    private membership: MembershipService,
  ) {}

  private utcDate(dateStr: string): Date {
    return utcDate(dateStr);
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
      // 统一杯型：只认标准杯/大杯，大杯按店铺统一加价（店铺没填加价就不算大杯）；
      // 其它规格名一律拒——以前未命中会按基础价放行，能用低价买到页面上没有的规格
      if (it.specName === '大杯') unitPrice = p.basePrice + (Number(shop?.largeCupExtra) || 0);
      else if (it.specName !== '标准杯') throw new BizError(ErrorCode.VALIDATION_ERROR, '规格不存在，请刷新后重试');
    } else if (p.specType === 2 && p.specConfig && it.specName) {
      const specs = p.specConfig as Array<{ name?: string; price?: number; desc?: string }>;
      const spec = specs.find((s) => s.name === it.specName);
      if (!spec) throw new BizError(ErrorCode.VALIDATION_ERROR, '规格不存在，请刷新后重试');
      unitPrice = spec.price;
    }
    return unitPrice + beanExtra;
  }

  private async assertShopBookable(shop: any, dateStr: string) {
    if (!shop) throw new BizError(ErrorCode.CAPACITY_CLOSED, '店铺不存在');
    // status：1营业 2休息 3关闭。后台「暂停接单」把 2 写进来，顾客侧必须给出可读原因，
    // 不能统一报“今日约满/关单”（那会让顾客以为是产能问题）。
    if (Number(shop.status) === 2) throw new BizError(ErrorCode.CAPACITY_CLOSED, '本店暂时休息，请稍后再来');
    if (Number(shop.status) !== 1) throw new BizError(ErrorCode.CAPACITY_CLOSED, '本店已暂停营业');
    const daily = await this.prisma.shopCapacityDaily.findUnique({
      where: { shopId_date: { shopId: shop.id, date: this.utcDate(dateStr) } },
    });
    if (daily?.closed || daily?.maxCapacity === 0) throw new BizError(ErrorCode.CAPACITY_CLOSED);
  }

  /** 堂食是“现在就要吃”，打烊后不能下堂食单；自取/外卖仍可按现有规则预约未来时段。 */
  private assertDineOpenNow(shop: any, now: Date) {
    const open = hhmmToMin(fmtHHmm(shop?.pickupStart) || '10:00');
    const close = hhmmToMin(fmtHHmm(shop?.pickupEnd) || '20:00');
    const cur = beijingNowParts(now).minuteOfDay;
    if (cur < open || cur > close) {
      const openText = fmtHHmm(shop?.pickupStart) || '10:00';
      const closeText = fmtHHmm(shop?.pickupEnd) || '20:00';
      throw new BizError(ErrorCode.VALIDATION_ERROR, `本店营业时间 ${openText}-${closeText}，现在已打烊，请明天再来`);
    }
  }

  /** 星期供应：只限制取餐日（哪天来取），不限下单日——任何一天都能下单、只能选那个星期几取货。
   *  例外：未来取货的星期品单算预约，须在取货日前一天的截止时刻（店铺 weekday_cutoff，默认 18:00）前下单，
   *  截止后只能订今天取货（当天取货不算预约、不受截止限制，今天仍可在线下单，只是不能再订未来日子）。 */
  private async assertWeekdaySale(dto: any, shop?: any) {
    const dateStr = dto.pickupDate;
    if (!dateStr && !(dto.items || []).some((it: any) => it?.pickupDate)) return;
    const catIds: number[] = [...new Set<number>((dto.items || []).map((it: any) => Number(it?.productId)))];
    if (!catIds.length) return;
    const prods = await this.prisma.product.findMany({
      // 商品 id 全局唯一，按 id 查即可；不能按 dto.shopId 过滤：收银台 skipShopCheck 时
      // dto.shopId 会被换成主店，过滤后查不到商品、星期校验被静默跳过
      where: { id: { in: catIds } },
      select: { id: true, categoryId: true },
    });
    const catIdSet = [...new Set(prods.map((p: any) => p.categoryId).filter(Boolean))];
    if (!catIdSet.length) return;
    const cats = await this.prisma.category.findMany({
      where: { id: { in: catIdSet } },
      select: { id: true, name: true, weekday: true },
    });
    const byId = new Map(cats.map((c) => [c.id, c]));
    const prodById = new Map(prods.map((p: any) => [p.id, p]));
    const cutoff = weekdayCutoffHHmm(shop?.weekdayCutoff);
    const now = new Date();
    // 逐行校验：同一商品可有多行且取货日不同，只查首行会漏掉后面行的星期/截止
    for (const it of dto.items || []) {
      const p = prodById.get(Number(it?.productId));
      if (!p) continue;
      const c = byId.get(p.categoryId);
      if (!c || c.weekday == null) continue;
      // 行自带取餐日优先（合并单各行日期不同时按行校验），缺省用整单日期
      const itemDate = String(it?.pickupDate || dateStr || '').slice(0, 10);
      if (!itemDate) continue;
      const [yy, mo, dd] = itemDate.split('-').map(Number);
      const wd = new Date(Date.UTC(yy, mo - 1, dd)).getUTCDay();
      const weekdayName = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][wd];
      if (c.weekday !== wd) {
        // 报错要告诉顾客“该甜品只在星期几取货”，不能把分类名当星期展示（旧文案“只在{c.name}供应”）
        const wantName = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][Number(c.weekday)] ?? '指定日';
        throw new BizError(ErrorCode.VALIDATION_ERROR, `「${c.name}」只在${wantName}取货，你选的是${weekdayName}，请换到${wantName}`);
      }
      if (!isWeekdayPreorderOpen(itemDate, now, cutoff)) {
        const wantName = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][Number(c.weekday)] ?? '指定日';
        throw new BizError(ErrorCode.VALIDATION_ERROR, `「${c.name}」预约已截止：${wantName}取货须在取货日前一天 ${cutoff} 前预订，现在只能订今天取货（当天仍可在线下单）`);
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

  // 统一日期窗（所有商品同一套）：取餐日距今天 0..7 天，不分商品「预约/现做」——预约只是取货日在今天之后。
  // 星期供应只过滤取餐日星期几（assertWeekdaySale）；当天取另须下单后 30 分钟起（时段细校验）。
  private assertSlotEligible(shop: any, dto: any, kinds: { hasInstant: boolean; hasPreorder: boolean }, now: Date) {
    const dateStr = dto.pickupDate ? String(dto.pickupDate) : '';
    const todayParts = beijingNowParts(now);
    if (dateStr) {
      const [yy, mo, dd] = dateStr.split('-').map(Number);
      const diff = Math.round((Date.UTC(yy, mo - 1, dd) - Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day)) / 86400000);
      if (diff < 0) throw new BizError(ErrorCode.VALIDATION_ERROR, '取餐日期不能早于今天');
      if (diff > 7) throw new BizError(ErrorCode.VALIDATION_ERROR, '最多提前 7 天预订');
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
    // 日期窗上限（7 天）已在上方日期级校验统一处理，这里不再按现做/预约分开设上限
    const chosenAbs = dayDiff * 1440 + chosenMin;

    // 最早可取：当天取须下单后 30 分钟起；未来取货的时段天然晚于今天，恒过（kinds.hasPreorder 不再影响时段，不保留旧的「预定类最早次日」特例）
    let earliest = -1;
    if (kinds.hasInstant) {
      earliest = Math.max(earliest, this.earliestAbsMin(now, 0.5, openMin, closeMin));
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
  async preview(userId: number, dto: any, opts?: { skipMemberBenefits?: boolean; skipShopCheck?: boolean }) {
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
    if (dto.serveType === SERVE.DINE) this.assertDineOpenNow(shop, now);
    await this.assertWeekdaySale(dto, shop);

    let totalAmount = 0;
    const items: any[] = [];
    // 预约与否看取货日（在今天之后=预约），不看商品标签；日期窗统一（今天起 7 天内），星期供应另行按取餐日校验
    const todayStrForStock = beijingNowParts(now).dateStr;
    let hasInstant = false;
    let hasPreorder = false;
    for (const it of dto.items) {
      const p = await this.prisma.product.findUnique({
        where: { id: it.productId },
        include: { categoryRel: { select: { preorder: true, id: true, parentId: true, memberOffEligible: true, isActive: true } } },
      });
      if (!p || !p.isActive) throw new BizError(ErrorCode.PRODUCT_INACTIVE);
      if (!opts?.skipShopCheck && Number(p.shopId) !== Number(dto.shopId)) throw new BizError(ErrorCode.VALIDATION_ERROR, '商品不属于本店，请刷新后重试');
      if (p.categoryRel && Number(p.categoryRel.isActive) === 0) {
        throw new BizError(ErrorCode.PRODUCT_INACTIVE, '该商品所属分类已停用，请刷新后重试');
      }
      if (p.contactOnly === 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '该商品仅联系定制，请直接联系店主，不支持在线下单');
      // 到店现货：库存 0 就售罄；未来取货的预约单不占当天现货，库存 0 也照收（最多只是后台提示）。
      // 该行实际交付日（行自带优先，缺省整单日期）在今天之后即为预约，与商品本身无关。
      const itemPickupDate = String(it.pickupDate || dto.pickupDate || '').slice(0, 10);
      const isFuturePickup = itemPickupDate > todayStrForStock;
      const isPre = isFuturePickup;
      if (!isFuturePickup && p.stock !== null && p.stock !== undefined && Number(p.stock) <= 0) {
        throw new BizError(ErrorCode.STOCK_INSUFFICIENT, `「${p.name}」今日已售罄，请换一款或明天再来`);
      }
      if (isPre) hasPreorder = true;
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
    // 非会员试算「如果是会员能省多少」（只做展示，不参与任何扣减）：确认页据此做入会钩子
    let wouldSaveOffCents = 0;
    let wouldSaveCupCents = 0;
    if (!isMember && !opts?.skipMemberBenefits) {
      const offEligible = await this.offEligibleFlags(items);
      // 入会立刻到账 1 杯：挑本单最贵的一杯可免单商品来抵
      let bestIdx = -1;
      let bestUnit = 0;
      items.forEach((it: any, i: number) => {
        if (it.product.freeCupEligible === 1 && Number(it.unitPrice) > bestUnit) {
          bestUnit = Number(it.unitPrice);
          bestIdx = i;
        }
      });
      let cups = 0;
      items.forEach((it: any, i: number) => {
        if (!offEligible[i]) return;
        cups += Math.max(0, Math.floor(Number(it.qty) || 0) - (i === bestIdx ? 1 : 0));
      });
      const sim = priceMemberOrder({
        isMember: true,
        goodsCents: totalAmount,
        freightCents: deliveryFee,
        cupCount: bestIdx >= 0 ? 1 : 0,
        cupDiscountCents: bestIdx >= 0 ? freeCupUnitDiscount(bestUnit, memberCfg.cupCap) : 0,
        orderOffCents: memberCfg.off,
        offEligibleCups: cups,
      });
      wouldSaveOffCents = sim.orderOffAppliedCents;
      wouldSaveCupCents = sim.cupDiscountCents;
    }
    if (isMember) {
      const available = await this.membership.countFreeCups(userId);
      for (const it of items) {
        if (!it.freeCup) continue;
        if (freeCupCount >= available) throw new BizError(ErrorCode.VALIDATION_ERROR, '免费名额用完了');
        if (it.product.freeCupEligible !== 1) {
          throw new BizError(ErrorCode.VALIDATION_ERROR, `「${it.product.name}」不能用免费名额，请选咖啡、茶饮类商品`);
        }
        freeCupCount += 1;
        freeCupDiscount += freeCupUnitDiscount(it.unitPrice, memberCfg.cupCap);
      }
      const offEligible = await this.offEligibleFlags(items);
      for (let idx = 0; idx < items.length; idx += 1) {
        const it: any = items[idx];
        if (!offEligible[idx]) continue;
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
      // 非会员：入会后本单能省多少（立减 + 入会首杯）；会员恒为 0
      memberWouldSaveOffCents: wouldSaveOffCents,
      memberWouldSaveCupCents: wouldSaveCupCents,
      memberWouldSaveCents: wouldSaveOffCents + wouldSaveCupCents,
    };
  }

  /**
   * 每行商品是否参与「每杯立减」：商品挂在小分类上，由它的大分类开关决定（大类没设就默认参与）；
   * 大分类直挂商品（无小分类）时看它自己；完全没分类的默认参与（不少给顾客优惠）。只查一次父分类。
   */
  private async offEligibleFlags(items: any[]): Promise<boolean[]> {
    const parentIds = [...new Set(items
      .map((i: any) => Number(i.product.categoryRel?.parentId))
      .filter((n: number) => Number.isInteger(n) && n > 0))];
    const parentCats = parentIds.length
      ? await this.prisma.category.findMany({ where: { id: { in: parentIds } }, select: { id: true, memberOffEligible: true } })
      : [];
    const parentEligible = new Map(parentCats.map((c: any) => [c.id, Number(c.memberOffEligible) !== 0]));
    return items.map((it: any) => {
      const rel: any = it.product.categoryRel;
      return rel?.parentId
        ? parentEligible.get(Number(rel.parentId)) !== false
        : Number(rel?.memberOffEligible ?? 1) !== 0;
    });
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
      return {
        mixed: false,
        totalAmount: r.totalAmount,
        freightAmount: r.freightAmount,
        discountAmount: r.discountAmount,
        finalAmount: r.finalAmount,
        isMember: r.isMember,
        freeCupCount: r.freeCupCount,
        freeCupDiscountCents: r.freeCupDiscountCents,
        orderOffAppliedCents: r.orderOffAppliedCents,
        memberOffCups: r.memberOffCups,
        freeCupsAvailable: r.freeCupsAvailable,
        memberOrderOffCents: r.memberOrderOffCents,
        freeCupCapCents: r.freeCupCapCents,
        memberWouldSaveOffCents: r.memberWouldSaveOffCents,
        memberWouldSaveCupCents: r.memberWouldSaveCupCents,
        memberWouldSaveCents: r.memberWouldSaveCents,
        subs: [] as any[],
      };
    }
    const subs: any[] = [];
    let totalAmount = 0;
    let freightAmount = 0;
    // 组级应收必须 = Σ 子单折后应付；旧实现只加商品额和运费、把会员优惠丢了，
    // 会员在确认页看到的价格会比实际扣款高，余额支付判断也会被抬高。
    let totalFinal = 0;
    let isMember = false;
    let freeCupCount = 0;
    let freeCupDiscountCents = 0;
    let orderOffAppliedCents = 0;
    let memberOffCups = 0;
    let freeCupsAvailable = 0;
    let memberOrderOffCents = 0;
    let freeCupCapCents = 0;
    // 入会能省：立减逐子单相加；入会首杯只有 1 杯，取各子单里最大的那杯（不能每个子单都算一杯）
    let wouldSaveOffCents = 0;
    let wouldSaveCupCents = 0;
    // 免费杯跨子单预算：每个子单 preview 都按全量可用数校验，逐单累加会把同 1 张杯在两单各算一次
    let freeCupBudget: number | null = null;
    let freeCupUsed = 0;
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
        if (r.isMember) {
          if (freeCupBudget == null) freeCupBudget = Math.max(0, Number(r.freeCupsAvailable) || 0);
          if (freeCupUsed + (Number(r.freeCupCount) || 0) > freeCupBudget) {
            subs.push({ pickupDate: subDto.pickupDate, pickupTimeStart: subDto.pickupTimeStart || '', totalAmount: 0, freightAmount: 0, discountAmount: 0, finalAmount: 0, ok: false, message: '免费名额用完了' });
            continue;
          }
          freeCupUsed += Number(r.freeCupCount) || 0;
        }
        subs.push({
          pickupDate: subDto.pickupDate,
          pickupTimeStart: subDto.pickupTimeStart || '',
          totalAmount: r.totalAmount,
          freightAmount: r.freightAmount,
          discountAmount: r.discountAmount,
          finalAmount: r.finalAmount,
          freeCupCount: r.freeCupCount,
          freeCupDiscountCents: r.freeCupDiscountCents,
          orderOffAppliedCents: r.orderOffAppliedCents,
          ok: true,
          message: '',
        });
        totalAmount += r.totalAmount;
        freightAmount += r.freightAmount;
        totalFinal += r.finalAmount;
        isMember = isMember || !!r.isMember;
        freeCupCount += Number(r.freeCupCount) || 0;
        freeCupDiscountCents += Number(r.freeCupDiscountCents) || 0;
        orderOffAppliedCents += Number(r.orderOffAppliedCents) || 0;
        memberOffCups += Number(r.memberOffCups) || 0;
        freeCupsAvailable = Math.max(freeCupsAvailable, Number(r.freeCupsAvailable) || 0);
        memberOrderOffCents = Number(r.memberOrderOffCents) || memberOrderOffCents;
        freeCupCapCents = Number(r.freeCupCapCents) || freeCupCapCents;
        wouldSaveOffCents += Number(r.memberWouldSaveOffCents) || 0;
        wouldSaveCupCents = Math.max(wouldSaveCupCents, Number(r.memberWouldSaveCupCents) || 0);
      } catch (e: any) {
        subs.push({ pickupDate: subDto.pickupDate, pickupTimeStart: subDto.pickupTimeStart || '', totalAmount: 0, freightAmount: 0, discountAmount: 0, finalAmount: 0, ok: false, message: e?.message || '试算失败' });
      }
    }
    const failed = subs.filter((s) => !s.ok);
    // 组级不再额外优惠：各子单的会员权益已在 preview 里算进 finalAmount；
    // 这里的 discountAmount 只是「商品+运费 − 折后合计」，用于前端展示优惠行，不能再参与扣减。
    const discountAmount = Math.max(0, totalAmount + freightAmount - totalFinal);
    return {
      mixed: true,
      subCount: subs.length,
      totalAmount,
      freightAmount,
      discountAmount,
      finalAmount: Math.max(0, totalFinal),
      isMember,
      freeCupCount,
      freeCupDiscountCents,
      orderOffAppliedCents,
      memberOffCups,
      freeCupsAvailable,
      memberOrderOffCents,
      freeCupCapCents,
      memberWouldSaveOffCents: wouldSaveOffCents,
      memberWouldSaveCupCents: wouldSaveCupCents,
      memberWouldSaveCents: wouldSaveOffCents + wouldSaveCupCents,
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
    const now = new Date();
    // 每个商品的实际交付日：item 自带 pickupDate，缺省取整单日期/今天（北京口径，与 previewGroup 的默认日期一致；禁用本地时区 getFullYear）
    const defaultDate = dto.pickupDate || beijingNowParts(now).dateStr;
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
          // 展示口径：商品+运费−折后合计。注意上面用于分摊的 discount 仍是 0，
          // 子单 finalAmount 已各自包含会员优惠，不能再按这个差额二次扣减。
          discountAmount: Math.max(0, totalGoods + totalFreight - totalFinal),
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

  async create(userId: number, dto: any, opts?: { paidByAdmin?: boolean; customerId?: number; silentCreate?: boolean; holdUnpaid?: boolean; skipZeroAutoPay?: boolean; skipMemberBenefits?: boolean; skipShopCheck?: boolean }) {
    const prev = await this.preview(userId, dto, { skipMemberBenefits: !!opts?.skipMemberBenefits, skipShopCheck: !!opts?.skipShopCheck });
    const shop = await this.prisma.shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw new BizError(ErrorCode.VALIDATION_ERROR, '店铺不存在');
    const paidByAdmin = !!opts?.paidByAdmin;
    // 收银台“顾客代点单”：管理员指定目标顾客时，现金单挂该顾客名下（否则挂店主，当散客）
    const customerId = opts?.customerId ?? null;
    // 消费方式：下单即定格（堂食/打包/外卖），后续扣包装与展示都按它
    const serveType = resolveServeType(dto);
    // preview 已校验过一次；建单前再校验一次店铺状态/关单日/堂食营业时间，
    // 防止「预览通过后店主点了暂停接单」这段窗口里把单建出来。
    await this.assertShopBookable(shop, dto.pickupDate);
    if (serveType === SERVE.DINE) this.assertDineOpenNow(shop, new Date());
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
    // 扣不扣今日现货按「行」取货日判断（与 preview 的售罄口径一致，见 preview 行级 isFuturePickup）：
    // 行取货日在今天之后的行不扣今日库存（stockDeducted=0）。不能用整单日期判——单单接口每行可带不同 pickupDate。
    const orderItems: any[] = [];
    // 需扣固定库存的商品清单：预检阶段只做校验与算价，扣减放进下方 P0 单事务（与建单同事务，原子）
    const stockItems: { productId: number; qty: number }[] = [];
    // 收银台（paidByAdmin）禁「今天取+未来取」混单：单级一个取餐时间表达不了两种交付节奏，店主拆单。顾客自助单走合并拆单不拦。
    let _hasInstant = false;
    let _hasPreorder = false;
    for (const it of dto.items) {
      // 预约按行取货日判断（在今天之后=预约）；categoryRel 只需 isActive 校验
      const p = await this.prisma.product.findUnique({
        where: { id: it.productId },
        include: { categoryRel: { select: { preorder: true, isActive: true } } },
      });
      if (!p || !p.isActive) throw new BizError(ErrorCode.PRODUCT_INACTIVE); // 事务前预检：尚无任何库存扣减，无需回补
      if (!opts?.skipShopCheck && Number(p.shopId) !== Number(dto.shopId)) throw new BizError(ErrorCode.VALIDATION_ERROR, '商品不属于本店，请刷新后重试');
      if (p.categoryRel && Number(p.categoryRel.isActive) === 0) {
        throw new BizError(ErrorCode.PRODUCT_INACTIVE, '该商品所属分类已停用，请刷新后重试');
      }
      const itemIsFuture = String(it.pickupDate || dto.pickupDate || '').slice(0, 10) > beijingNowParts(new Date()).dateStr;
      if (itemIsFuture) _hasPreorder = true;
      else _hasInstant = true;
      // 冰热/豆子归一 + 单价重算（大杯加价、豆子加价都在服务端算，不信任前端）
      const { temp } = this.resolveTemp(p, it.temp);
      const beanInfo = this.resolveBean(p, shop, it.bean);
      const unitPrice = this.calcUnitPrice(p, shop, it, beanInfo.beanExtra);
      const subtotal = unitPrice * it.qty;
      // 到店现货才扣库存；预约单不占当天现货（stock_deducted=0，取消时也不回补）。
      // 明天单同理：不扣今日库存，与 preview 的售罄拦截口径保持一致（否则试算过、提交被库存拦下）。
      if (!itemIsFuture && p.stock !== null && p.stock !== undefined) {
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
        stockDeducted: itemIsFuture ? 0 : 1,
      });
    }
    // 收银台混单拦截：事务前预检（尚未扣任何库存），违反直接拒、不产生半截单
    if (paidByAdmin && _hasInstant && _hasPreorder) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '收银台需将今天取与未来取的商品分开下单（不同取货日请另开一单）');
    }

    let addressSnapshot = null;
    if (dto.deliveryType === 2 && dto.addressId) {
      const addr = await this.prisma.address.findFirst({
        where: { id: dto.addressId, userId },
      });
      if (!addr) throw new BizError(ErrorCode.VALIDATION_ERROR, '地址无效'); // 事务前预检：尚无任何库存扣减
      addressSnapshot = { ...addr, phone: maskPhone(aesDecrypt(addr.phoneEncrypted)) };
    }

    // P0 单事务：扣库存 + 建单 + 写状态日志（+ 自动付款）同一事务，要么全成要么全不算。
    // 旧实现「先独立事务扣库存、失败再应用层补偿」在补偿也失败时会静默泄漏库存——补偿层已整层删除。
    // 扣减按 productId 排序：并发事务以相同顺序拿行锁，避免多商品交叉加锁造成死锁。
    stockItems.sort((a, b) => a.productId - b.productId);
    // 自动付款口径：收银台现金单（非挂单）和 0 元单，在**建单事务内**直接置为已付款。
    // 旧实现先建 status=1、事务外再 update 成 2：极小概率被并发取消/超时任务插进来，
    // 留下“钱收了、单已取消”的半截状态。0 元组合子单传 skipZeroAutoPay，仍保持待付款随组激活。
    const autoPaid = !(paidByAdmin && opts?.holdUnpaid)
      && !opts?.skipZeroAutoPay
      && (paidByAdmin || Number(prev.finalAmount) === 0);
    const autoPayFree = Number(prev.finalAmount) === 0;
    const autoPayMethod = autoPayFree ? 0 : 9;
    const autoPayOperatorType = autoPayFree ? 2 : 3;
    const autoPayNote = autoPayFree ? 'free-order' : 'admin-cash-order';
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
      // 自动付款：与建单同事务，避免“钱收了、单被并发取消”
      if (autoPaid) {
        const pickupCode = await genUniquePickupCode(tx, dto.shopId, pickDate, dto.deliveryType);
        const paid = await tx.order.updateMany({
          where: { id: o.id, status: 1 },
          data: {
            status: 2,
            payTime: new Date(),
            paidAmount: autoPayFree ? 0 : prev.finalAmount,
            payMethod: autoPayMethod,
            pickupCode,
          },
        });
        if (paid.count !== 1) throw new BizError(ErrorCode.ORDER_STATUS_INVALID);
        await tx.orderStatusLog.create({
          data: { orderId: o.id, fromStatus: 1, toStatus: 2, operatorType: autoPayOperatorType, operatorId: userId, note: autoPayNote },
        });
      }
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
        if (cups.length !== cupCount) throw new BizError(ErrorCode.VALIDATION_ERROR, '免费名额用完了，请刷新后重试');
        const claimed = await tx.freeCup.updateMany({
          where: { id: { in: cups.map((c) => c.id) }, userId, status: 1 },
          data: { status: 2, usedOrderId: o.id, usedAt: new Date() },
        });
        if (claimed.count !== cupCount) throw new BizError(ErrorCode.VALIDATION_ERROR, '免费名额已被使用，请刷新后重试');
      }
      return { ...o, status: autoPaid ? 2 : 1 };
    });

    if (autoPaid) {
      // 已付款副作用：会员结算（幂等，失败不阻断已完成的付款）。原料库存已下线，不再自动扣料。
      try { await this.membership.onOrderPaid(order.id); } catch (e: any) {
        logger.error({ orderId: order.id, err: e?.message || e }, 'member.onOrderPaid');
      }
      // 0 元单（含收银台 0 元）给顾客发“支付成功”；现金单当面结账不发，避免给店主自己刷通知
      if (autoPayFree) this.queue.enqueueNotify({ type: 'order-paid', orderId: order.id });
    } else if (!paidByAdmin && !opts?.silentCreate) {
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
