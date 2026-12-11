import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { QueueService } from '../../common/queue/queue.service';
import { OrderService } from '../order/order.service';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { beijingNowParts } from '../../common/utils/beijing-time';
import { MAX_TABLE_NO } from '../../common/utils/dine';
import { getLogger } from '../../common/logger/logger';

const logger = getLogger('Shop');

/** 北京日历今天 0 点的 UTC Date（用于 @db.Date 比较，与 capacityDay 的 UTC 构造同口径） */
function beijingTodayStart(): Date {
  const p = beijingNowParts();
  return new Date(Date.UTC(p.year, p.month - 1, p.day));
}

@Injectable()
export class ShopService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private queue: QueueService,
    private orders: OrderService,
  ) {}

  async detail(id: number) {
    const shop = await this.prisma.shop.findUnique({ where: { id } });
    if (!shop) throw new BizError(ErrorCode.VALIDATION_ERROR, '店铺不存在');
    const baker = await this.prisma.user.findUnique({ where: { id: shop.bakerId } });
    return {
      ...shop,
      baker: baker ? { id: baker.id, nickname: baker.nickname, avatar: baker.avatar } : null,
    };
  }

  async update(userId: number, id: number, dto: any) {
    const shop = await this.prisma.shop.findUnique({ where: { id } });
    if (!shop) throw new BizError(ErrorCode.PERMISSION_DENIED);
    if (shop.bakerId !== userId) throw new BizError(ErrorCode.PERMISSION_DENIED);
    return this.prisma.shop.update({ where: { id }, data: dto });
  }

  async products(shopId: number, categoryId?: number) {
    // categoryId 参数 = 小分类 id；不传返回全部启用商品。菜单页按“小分类”过滤即走这里。
    const [list, cats, cfgRow] = await Promise.all([
      this.prisma.product.findMany({
        where: { shopId, isActive: 1, ...(categoryId ? { categoryId } : {}) },
        orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
        include: { categoryRel: { select: { id: true, name: true, parentId: true, preorder: true, memberOffEligible: true } } },
      }),
      this.prisma.category.findMany({ where: { shopId }, select: { id: true, name: true, parentId: true, memberOffEligible: true } }),
      // 每杯立减金额（营销信息，公开）：非会员也要能在菜单上看到「会员 ¥X」的钩子
      this.prisma.memberConfig.findUnique({ where: { id: 1 }, select: { orderOffCents: true } }),
    ]);
    // 补充大分类名（顾客端点单页用它渲染大标签）
    const nameById = new Map(cats.map((c: any) => [c.id, c.name]));
    const catById = new Map(cats.map((c: any) => [c.id, c]));
    const offCents = Math.max(0, Number(cfgRow?.orderOffCents ?? 200));
    // 会员每杯立减：商品挂在小分类上，是否参与由它的大分类决定（大类没设 = 参与）
    const eligibleOf = (rel: any) => {
      if (!rel) return 1;
      const parent = rel.parentId ? catById.get(rel.parentId) : null;
      const flag = parent ? parent.memberOffEligible : rel.memberOffEligible;
      return Number(flag) === 0 ? 0 : 1;
    };
    return list.map((p: any) => ({
      ...p,
      preorder: 0, // 已下线：预约看取货日，商品不再分预约类（恒 0，见 product.service 同口径）
      // 1=该商品参与会员每杯立减；0=不参与（甜品等）。金额同时下发，未登录也能显示钩子。
      memberOffEligible: eligibleOf(p.categoryRel),
      memberOffCents: eligibleOf(p.categoryRel) === 1 ? offCents : 0,
      categoryRel: p.categoryRel
        ? { ...p.categoryRel, parentName: p.categoryRel.parentId ? nameById.get(p.categoryRel.parentId) || null : p.categoryRel.name }
        : null,
    }));
  }

  /**
   * 扫桌码校验：顾客扫了「N 号桌」的码，进店前先问一句「这张桌存在吗」。
   * 为什么不让小程序自己判断：桌数只有后端知道，且小店随时会改桌数（加桌/撤桌）。
   * 校验失败不阻断进店（返回 valid:false + 提示语），顾客照样能点单——只是不带桌号，
   * 否则撤掉的那张桌码贴在桌上会让顾客直接卡在门口。
   */
  async checkTable(shopId: number, tableNo: number) {
    const shop = await this.prisma.shop.findUnique({ where: { id: shopId }, select: { tableCount: true } });
    if (!shop) throw new BizError(ErrorCode.VALIDATION_ERROR, '店铺不存在');
    const count = Number(shop.tableCount) || 0;
    if (!Number.isInteger(tableNo) || tableNo < 1 || tableNo > MAX_TABLE_NO) {
      return { valid: false, tableNo: null, tableCount: count, message: '桌码无效，请让店员重新张贴' };
    }
    if (count > 0 && tableNo > count) {
      return { valid: false, tableNo: null, tableCount: count, message: `本店只有 ${count} 张桌，请让店员确认桌号` };
    }
    // count=0 = 本店没启用桌码。可能是店主撤了桌数、或顾客扫的是别的店残留的旧码。
    // 不返回 valid=true：否则会把一个“店里不存在的桌号”记进订单，店主看到会莫名。
    if (count <= 0) {
      return { valid: false, tableNo: null, tableCount: 0, message: '本店暂未启用扫码点单，直接点单即可' };
    }
    return { valid: true, tableNo, tableCount: count, message: '' };
  }

  async ensureBaker(userId: number, shopId: number) {
    const shop = await this.prisma.shop.findUnique({ where: { id: shopId } });
    if (!shop || shop.bakerId !== userId) throw new BizError(ErrorCode.PERMISSION_DENIED);
    return shop;
  }

  async capacityMonth(shopId: number, month: string) {
    return this.computeMonthCapacity(shopId, month);
  }

  async capacityDay(shopId: number, date: string) {
    const [y, m, d] = date.split('-').map(Number);
    // @db.Date 列 Prisma 按 UTC 读写（00:00 UTC），必须用 UTC 构造（本地构造会写到前一天）
    const dt = new Date(Date.UTC(y, m - 1, d));
    const today = beijingTodayStart();
    return this.resolveDayCapacity(shopId, dt, today);
  }

  private async computeMonthCapacity(shopId: number, month: string) {
    const [y, m] = month.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1));
    const next = new Date(Date.UTC(y, m, 1));
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const today = beijingTodayStart();
    // 一次取整月：之前按天逐条 findUnique，打开一次后台要打 28~31 次库
    const rows = await this.prisma.shopCapacityDaily.findMany({
      where: { shopId, date: { gte: first, lt: next } },
      select: { date: true, closed: true, maxCapacity: true },
    });
    const byDate = new Map(rows.map((r: any) => [r.date.toISOString().slice(0, 10), r]));
    const days: any[] = [];
    for (let d = 1; d <= lastDay; d++) {
      const date = new Date(Date.UTC(y, m - 1, d));
      const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      if (date < today) {
        days.push({ date: dateStr, status: 'passed', remaining: 0, max: 0 });
        continue;
      }
      const daily = byDate.get(dateStr);
      if (daily?.closed || daily?.maxCapacity === 0) {
        days.push({ date: dateStr, status: 'closed', remaining: 0, max: 0 });
      } else {
        days.push({ date: dateStr, status: 'available', remaining: 999, max: 999 });
      }
    }
    return { shopId, month, days };
  }

  private async resolveDayCapacity(shopId: number, date: Date, today: Date) {
    if (date < today) return { status: 'passed', remaining: 0, max: 0 };
    const daily = await this.prisma.shopCapacityDaily.findUnique({
      where: { shopId_date: { shopId, date } },
    });
    if (daily?.closed || daily?.maxCapacity === 0) return { status: 'closed', remaining: 0, max: 0 };
    // 产能规则已移除：无“紧急关单”的日期不限制（999 可约）
    return { status: 'available', remaining: 999, max: 999 };
  }

  // 恢复某日接单：只把「关闭」标记清掉，不复活已取消的订单（那些要店主人工处理）。
  // 999 与 resolveDayCapacity 的「不限量」同口径；关单前的 usedCount 保留，不影响现有订单。
  async reopenDay(userId: number, shopId: number, dateStr: string) {
    await this.ensureBaker(userId, shopId);
    const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) throw new BizError(ErrorCode.VALIDATION_ERROR, '日期格式应为 YYYY-MM-DD');
    const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    const row = await this.prisma.shopCapacityDaily.findUnique({
      where: { shopId_date: { shopId, date } },
    });
    if (!row) return { ok: true, changed: false };
    await this.prisma.shopCapacityDaily.update({
      where: { shopId_date: { shopId, date } },
      data: { closed: 0, maxCapacity: 999 },
    });
    return { ok: true, changed: true };
  }

  async closeDay(userId: number, shopId: number, dto: { date: string; reason: string }) {
    await this.ensureBaker(userId, shopId);
    const [y, m, d] = dto.date.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    const orders = await this.prisma.order.findMany({
      where: { shopId, pickupDate: date, status: { in: [1, 2] } },
      include: { items: true, statusLogs: { select: { note: true } } },
    });
    let autoCancelled = 0;
    // 组合单子单不逐张取消：微信预支付单是拿组号拉起的，逐张 closeorder 线上必然 ORDER_NOT_EXIST，
    // canCancelUnpaid 会把它当“可以取消”，结果只取消掉组里几张子单 → 组永远停在待付款、
    // 库存和免费杯全挂死。组子单统一交给 cancelGroup 整组取消（它先关组号微信单）。
    // 先收集「该日还有 status=1 子单」的组。
    const pendingGroupSubs = orders.filter((o: any) => o.status === 1 && o.groupId != null);
    const groupIds = [...new Set(pendingGroupSubs.map((o: any) => Number(o.groupId)))];
    for (const gid of groupIds) {
      let g: any;
      try {
        g = await this.prisma.orderGroup.findUnique({
          where: { id: gid },
          select: { id: true, userId: true, status: true },
        });
      } catch (e: any) {
        logger.error({ groupId: gid, err: e?.message || e }, 'emergency-close group load failed');
        continue;
      }
      if (!g) {
        logger.error({ groupId: gid }, 'emergency-close group missing, sub-orders left pending');
        continue;
      }
      // 组非待付款（已付/已取消）：已付的交给店主人工处理，已取消的由超时任务的孤儿清扫兜底，
      // 这里不能去动子单（否则会出现“组已付款但子单被取消”的账实不符）。
      if (g.status !== 1) {
        logger.info({ groupId: gid, status: g.status }, 'emergency-close group skipped (group not pending)');
        continue;
      }
      try {
        await this.orders.cancelGroup(g.userId, g.id, { operatorType: 3, operatorId: userId, note: 'emergency-close' });
        autoCancelled += pendingGroupSubs.filter((o: any) => Number(o.groupId) === gid).length;
      } catch (e: any) {
        // 组内已有已付子单（cancelGroup 明确拒绝）或微信关单拿不到准确状态：保持现状，绝不退化成逐张取消
        const msg: string = e?.message || '';
        if (msg.includes('已付款') || msg.includes('状态')) {
          logger.warn({ groupId: gid, err: msg }, 'emergency-close group not cancellable, left as-is');
        } else {
          logger.error({ groupId: gid, err: msg }, 'emergency-close group cancel failed');
        }
      }
    }
    for (const o of orders) {
      // 组合单子单不在这里取消（同上，必须整组走 cancelGroup）
      if (o.status === 1 && o.groupId == null) {
        // 收银台挂单（先吃后付）与超时任务的豁免口径保持一致：
        // 顾客可能已经消费，紧急关单不能静默把单取消；交给后台手动取消。
        const isCashHold = (o.statusLogs || []).some((l: any) => l.note === 'admin-cash-hold');
        if (isCashHold) {
          logger.info({ orderId: o.id }, 'emergency-close skip cash-hold order');
        } else {
          if (!(await this.orders.canCancelUnpaid(o))) continue;
          // P0-3：翻转 + 回补 + 日志同事务
          const done = await this.orders.cancelUnpaidAtomically(o, 'cancel-restore', {
            operatorType: 3, operatorId: userId, note: 'emergency-close',
          });
          if (done) autoCancelled += 1;
        }
      }
      // 通知照旧逐单发（含组合单子单）：组取消本身不再另发，避免同一顾客收两遍
      this.queue.enqueueNotify({
        type: 'emergency-close',
        orderId: o.id,
        userId: o.userId,
        shopId,
        reason: dto.reason,
      });
    }
    await this.prisma.shopCapacityDaily.upsert({
      where: { shopId_date: { shopId, date } },
      create: { shopId, date, maxCapacity: 0, usedCount: 0, closed: 1 },
      update: { closed: 1, maxCapacity: 0 },
    });
    return { ok: true, affectedOrders: orders.length, autoCancelled };
  }
}