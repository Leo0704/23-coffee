import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { PrismaService } from '../../common/prisma/prisma.service';
import { NotificationService } from './notification.service';
import { sendAlert } from '../../common/alert/alert';

// 消费 queue-notify 队列：把下单/支付/进度等事件真正写成用户可见的站内通知
@Injectable()
export class NotificationWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('NotificationWorker');
  private worker?: Worker;
  private connection?: IORedis;

  constructor(private prisma: PrismaService, private notification: NotificationService) {}

  onModuleInit() {
    this.connection = new IORedis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
      maxRetriesPerRequest: null,
    });
    // 同 QueueService：ioredis error 无人接会抛错，先接住只记日志（Worker 自身重连/重试）
    this.connection.on('error', (e: any) => this.logger.warn(`notify worker redis error: ${e?.message || e}`));
    // 队列名与 QueueService 中 QUEUES.NOTIFY 保持一致
    // 重试/退避由入队侧（enqueueNotify）的 attempts/backoff 提供，这里只负责消费
    this.worker = new Worker('queue-notify', (job) => this.handle(job.data), {
      connection: this.connection,
    });
    this.worker.on('failed', (job, err) => {
      this.logger.error(`notify job ${job?.id} (type=${job?.data?.type}, orderId=${job?.data?.orderId}) failed after ${job?.attemptsMade} attempts: ${err?.message}`);
      // 只在「最后一次尝试也失败」才告警：BullMQ failed 每次尝试都触发，无条件发会把告警刷成风暴
      const maxAttempts = job?.opts?.attempts ?? 1;
      if (job && job.attemptsMade >= maxAttempts) {
        // P1-5：重试耗尽的资金相关队列事件推外部 webhook（注释里写了一直没接的那个"可接告警"）
        void sendAlert('队列任务失败', `通知队列 job ${job?.id}（type=${job?.data?.type}, orderId=${job?.data?.orderId}）重试 ${job?.attemptsMade} 次后仍失败：${err?.message}`).catch(() => {});
      }
    });
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.connection?.quit();
  }

  // 根据事件类型解析出接收用户并写入通知；link 指向小程序订单详情页
  private async handle(payload: any) {
    // 组合单子单的「下单成功/支付成功」要落到组详情：子单详情没有付款入口，
    // 顾客点通知进去会看到一个待付款但没有按钮的页面。
    const orderLink = (order: any) => Number(order?.groupId)
      ? `/pages/order/group?id=${order.groupId}`
      : `/pages/order/detail?id=${order.id}`;

    if (payload.type === 'emergency-close') {
      const dupClose = await this.prisma.notification.findFirst({
        where: { userId: payload.userId, relatedId: payload.orderId, title: '订单变动通知' },
        select: { id: true },
      });
      if (!dupClose) {
        await this.notification.push(
          payload.userId,
          4,
          '订单变动通知',
          payload.reason || '因咖啡师临时闭店，您的订单可能受到影响，请留意后续联系',
          `/pages/order/detail?id=${payload.orderId}`,
          payload.orderId,
        );
      }
      return;
    }

    const orderId = payload.orderId;
    if (!orderId) return;
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true, shop: true },
    });
    if (!order) {
      // 订单不存在/已删除：永久性缺失，重试无意义，留痕便于对账（不静默吞）
      this.logger.warn(`notify job: order ${orderId} not found (type=${payload.type}), dropped`);
      return;
    }
    const userId = order.userId;

    // 站内信去重：worker 在 push 后崩溃未 ack 会被 BullMQ 重投，没有这道检查同一通知会推两遍。
    // 只去重站内信本身；微信订阅消息在 paid 分支照常尝试（重复订阅消息的危害小于漏发）。
    const pushOnce = async (title: string, content: string, link: string) => {
      const exists = await this.prisma.notification.findFirst({
        where: { userId, relatedId: orderId, title },
        select: { id: true },
      });
      if (!exists) await this.notification.push(userId, 1, title, content, link, orderId);
    };
    switch (payload.type) {
      case 'order-created':
        await pushOnce('下单成功', '订单已提交，请尽快完成支付', orderLink(order));
        break;
      case 'order-paid':
        await pushOnce('支付成功', '订单已支付成功，我们开始准备啦', orderLink(order));
        await this.notification.sendOrderSubscribe(order);
        break;
      case 'order-completed':
      case 'order-status': {
        if (payload.type === 'order-status' && payload.newStatus !== 8) break;
        await pushOnce('订单完成', '感谢惠顾，期待与您的下次相遇', orderLink(order));
        break;
      }
      default:
        break;
    }
  }
}
