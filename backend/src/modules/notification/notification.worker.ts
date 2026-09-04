import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { PrismaService } from '../../common/prisma/prisma.service';
import { NotificationService } from './notification.service';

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
    this.worker = new Worker('queue-notify', (job) => this.handle(job.data), {
      connection: this.connection,
    });
    this.worker.on('failed', (job, err) => {
      this.logger.error(`notify job ${job?.id} failed: ${err?.message}`);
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
    const order = await (this.prisma as any).order.findUnique({
      where: { id: orderId },
      include: { items: true, shop: true },
    });
    if (!order) return;
    const userId = order.userId;

    switch (payload.type) {
      case 'order-created':
        await this.notification.push(userId, 1, '下单成功', '订单已提交，请尽快完成支付', orderLink(orderId), orderId);
        break;
      case 'order-paid':
        await this.notification.push(userId, 1, '支付成功', '订单已支付成功，我们开始准备啦', orderLink(orderId), orderId);
        await this.notification.sendOrderSubscribe('order-paid', order);
        break;
      case 'order-baked':
        await this.notification.push(userId, 2, '甜品已备好', payload.progressContent || '您的甜品已备好啦，请留意配送/自提通知', orderLink(orderId), orderId);
        await this.notification.sendOrderSubscribe('order-ready', order);
        break;
      case 'order-completed':
        await this.notification.push(userId, 1, '订单完成', '感谢惠顾，期待与您的下次相遇', orderLink(orderId), orderId);
        break;
      case 'order-status': {
        const map: Record<number, string> = { 3: '开始制作', 4: '已备好', 5: '配送中', 6: '已送达', 7: '可自提', 8: '已完成' };
        const text = map[payload.newStatus];
        if (text) {
          await this.notification.push(userId, 1, '订单状态更新', `您的订单${text}`, orderLink(orderId), orderId);
        }
        if (payload.newStatus === 4 || payload.newStatus === 7) {
          await this.notification.sendOrderSubscribe('order-ready', order);
        }
        break;
      }
      case 'refund-applied':
        await this.notification.push(userId, 3, '退款申请已提交', '我们会尽快处理您的退款申请，请耐心等待', orderLink(orderId), orderId);
        await this.notification.sendOrderSubscribe('refund', order);
        break;
      default:
        break;
    }
  }
}
