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
    // 权益提醒（召回）：未配则只发站内信。模板关键词见 benefitRemindKeys()
    const benefitRemind = process.env.WX_TPL_BENEFIT_REMIND || '';
    // 刻意没有退款模板：本项目不提供退款功能，不给顾客发退款通知（2026-12 店主决定）
    return {
      orderPaid,
      benefitRemind,
      tmplIds: [orderPaid, benefitRemind].filter(Boolean),
    };
  }

  /**
   * 权益提醒模板的两个字段名（「权益内容」「温馨提示」）。不同模板字段名不一样，
   * 用 WX_TPL_BENEFIT_REMIND_KEYS=thing1,thing2 配置；两个字段都必须是 thing 类（20 字以内）。
   */
  private benefitRemindKeys(): [string, string] {
    const raw = String(process.env.WX_TPL_BENEFIT_REMIND_KEYS || 'thing1,thing2').split(',').map((s) => s.trim()).filter(Boolean);
    return [raw[0] || 'thing1', raw[1] || 'thing2'];
  }

  /** 权益未使用提醒（召回）：模板未配、用户未授权或配额用完时静默跳过 */
  async sendBenefitRemind(userId: number, benefit: string, tip: string, link: string) {
    const templateId = this.subscribeTemplates().benefitRemind;
    if (!templateId) return;
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { openid: true } });
    if (!user?.openid) return;
    const [k1, k2] = this.benefitRemindKeys();
    try {
      await sendSubscribeMessage({
        openid: user.openid,
        templateId,
        page: String(link || '/pages/index/index').replace(/^\//, ''),
        data: { [k1]: { value: thing(benefit) }, [k2]: { value: thing(tip) } },
      });
    } catch (e: any) {
      this.logger.warn(`subscribe benefit-remind user ${userId}: ${e?.message || e}`);
    }
  }

  /** 支付成功后尝试发微信订阅消息。模板 ID 未配或用户未授权时静默跳过。 */
  async sendOrderSubscribe(order: any) {
    const templateId = this.subscribeTemplates().orderPaid;
    if (!templateId) return;
    const user = await this.prisma.user.findUnique({ where: { id: order.userId }, select: { openid: true } });
    if (!user?.openid) return;
    const items = order.items || [];
    const productName = thing(items.map((it: any) => it.productSnapshot?.name || it.specName).filter(Boolean).join('、') || '咖啡');
    // 组合单子单落到组详情：子单详情没有付款入口，顾客点订阅消息会卡住
    const page = Number(order.groupId)
      ? `pages/order/group?id=${order.groupId}`
      : `pages/order/detail?id=${order.id}`;
    const data = {
      character_string1: { value: String(order.orderNo).slice(0, 32) },
      amount2: { value: `¥${((order.finalAmount || 0) / 100).toFixed(2)}` },
      time3: { value: wxTime(order.payTime || new Date()) },
      thing4: { value: productName },
    };
    try {
      await sendSubscribeMessage({ openid: user.openid, templateId, page, data });
    } catch (e: any) {
      this.logger.warn(`subscribe order-paid order ${order.id}: ${e?.message || e}`);
    }
  }
}