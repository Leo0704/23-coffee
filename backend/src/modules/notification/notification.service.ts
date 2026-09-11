import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { sendSubscribeMessage } from '../../common/utils/wx';

function thing(s: string) {
  const t = String(s || '').trim();
  if (!t) return '23COFFEE';
  return t.length > 20 ? t.slice(0, 19) + '…' : t;
}

function wxTime(d = new Date()) {
  const p = new Date(d.getTime() + 8 * 3600_000).toISOString();
  return `${p.slice(0, 4)}年${p.slice(5, 7)}月${p.slice(8, 10)}日 ${p.slice(11, 16)}`;
}

@Injectable()
export class NotificationService {
  private readonly logger = new Logger('Notify');
  constructor(private prisma: PrismaService) {}

  async list(userId: number, page: number, pageSize: number) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const [list, total] = await Promise.all([
      this.prisma.notification.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.notification.count({ where: { userId } }),
    ]);
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
  }

  async unreadCount(userId: number) {
    const count = await this.prisma.notification.count({ where: { userId, isRead: 0 } });
    return { count };
  }

  async read(userId: number, id: number) {
    await this.prisma.notification.updateMany({ where: { id, userId }, data: { isRead: 1 } });
    return { ok: true };
  }

  async readAll(userId: number) {
    await this.prisma.notification.updateMany({ where: { userId, isRead: 0 }, data: { isRead: 1 } });
    return { ok: true };
  }

  async push(userId: number, type: number, title: string, content: string, link?: string, relatedId?: number) {
    await this.prisma.notification.create({
      data: { userId, type, title, content, link: link ?? null, relatedId: relatedId ?? null },
    });
  }

  subscribeTemplates() {
    const orderPaid = process.env.WX_TPL_ORDER_PAID || '';
    const orderReady = process.env.WX_TPL_ORDER_READY || '';
    // 刻意没有 refund 模板：退款是店主线下人工办理并登记台账，不给顾客发微信通知（2026-09 店主确认）
    return {
      orderPaid,
      orderReady,
      tmplIds: [orderPaid, orderReady].filter(Boolean),
    };
  }

  /**
   * 在站内通知之外，尝试发微信订阅消息。模板 ID 未配或用户未授权时静默跳过。
   *
   * ⚠️ 接线现状（2026-09 核实，改之前先读这段）：
   *   · 'order-paid'（支付成功）—— **唯一真正在用的**，调用方在 notification.worker 的 order-paid 分支。
   *   · 'order-ready'（可取餐）—— 全仓无调用方。根因：订单状态机只有 1待付款→2已付款→8已完成，
   *     **没有「出餐/可取餐」这个状态**，所以没有触发点。模板填了也不会发出。
   *   要做「咖啡做好提醒顾客取餐」，得先在状态机里加一个出餐环节，再在这里接上（见
   *   .workbuddy/artifacts/小程序上线就绪度评估.md 第七节）。
   */
  async sendOrderSubscribe(kind: 'order-paid' | 'order-ready', order: any) {
    const tpls = this.subscribeTemplates();
    const map: Record<string, string> = {
      'order-paid': tpls.orderPaid,
      'order-ready': tpls.orderReady,
    };
    const templateId = map[kind];
    if (!templateId) return;
    const user = await this.prisma.user.findUnique({ where: { id: order.userId }, select: { openid: true } });
    if (!user?.openid) return;
    const items = order.items || [];
    const productName = thing(items.map((it: any) => it.productSnapshot?.name || it.specName).filter(Boolean).join('、') || '咖啡');
    const page = `pages/order/detail?id=${order.id}`;
    const amount = `¥${((order.finalAmount || 0) / 100).toFixed(2)}`;
    let data: Record<string, { value: string }>;
    if (kind === 'order-paid') {
      data = {
        character_string1: { value: String(order.orderNo).slice(0, 32) },
        amount2: { value: amount },
        time3: { value: wxTime(order.payTime || new Date()) },
        thing4: { value: productName },
      };
    } else {
      // order-ready（可取餐）：当前无触发点，见方法头注释
      const isDelivery = Number(order.deliveryType) === 2;
      data = {
        character_string1: { value: String(isDelivery ? order.orderNo : (order.pickupCode || order.orderNo)).slice(0, 32) },
        thing2: { value: thing(order.shop?.name || '23COFFEE') },
        thing3: { value: productName },
        thing4: { value: isDelivery ? '按地址配送，请保持电话畅通' : '到店出示取餐码即可' },
      };
    }
    try {
      await sendSubscribeMessage({ openid: user.openid, templateId, page, data });
    } catch (e: any) {
      this.logger.warn(`subscribe ${kind} order ${order.id}: ${e?.message || e}`);
    }
  }
}