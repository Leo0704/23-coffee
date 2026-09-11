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
    // 队列名与 QueueService 中 QUEUES.NOTIFY 保持一致
    // 重试/退避由入队侧（enqueueNotify）的 attempts/backoff 提供，这里只负责消费
    this.worker = new Worker('queue-notify', (job) => this.handle(job.data), {
      connection: this.connection,
    });
    this.worker.on('failed', (job, err) => {
      this.logger.error(`notify job ${job?.id} (type=${job?.data?.type}, orderId=${job?.data?.orderId}) failed after ${job?.attemptsMade} attempts: ${err?.message}`);
      // P1-5：重试耗尽的资金相关队列事件推外部 webhook（注释里写了一直没接的那个"可接告警"）
      void sendAlert('队列任务失败', `通知队列 job ${job?.id}（type=${job?.data?.type}, orderId=${job?.data?.orderId}）重试 ${job?.attemptsMade} 次后仍失败：${err?.message}`).catch(() => {});
    });
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.connection?.quit();
  }

  // 根据事件类型解析出接收用户并写入通知；link 指向小程序订单详情页
  private async handle(payload: any) {
    const orderLink = (orderId: number) => `/pages/order/detail?id=${orderId}`;

    if (payload.type === 'emergency-close') {
      await this.notification.push(
        payload.userId,
        4,
        '订单变动通知',
        payload.reason || '因咖啡师临时闭店，您的订单可能受到影响，请留意后续联系',
        orderLink(payload.orderId),
        payload.orderId,
      );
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

    switch (payload.type) {
      case 'order-created':
        await this.notification.push(userId, 1, '下单成功', '订单已提交，请尽快完成支付', orderLink(orderId), orderId);
        break;
      case 'order-paid':
        await this.notification.push(userId, 1, '支付成功', '订单已支付成功，我们开始准备啦', orderLink(orderId), orderId);
        await this.notification.sendOrderSubscribe('order-paid', order);
        break;
      case 'order-completed':
      case 'order-status': {
        if (payload.type === 'order-status' && payload.newStatus !== 8) break;
        await this.notification.push(userId, 1, '订单完成', '感谢惠顾，期待与您的下次相遇', orderLink(orderId), orderId);
        break;
      }
      default:
        break;
    }
  }
}
