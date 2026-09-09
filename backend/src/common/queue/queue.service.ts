import { Injectable, OnModuleInit } from '@nestjs/common';
import { Queue, ConnectionOptions } from 'bullmq';
import IORedis from 'ioredis';

const QUEUES = {
  NOTIFY: 'queue-notify',
  MATERIAL: 'queue-material',
  MEMBERSHIP: 'queue-membership',
};

@Injectable()
export class QueueService implements OnModuleInit {
  private connection: ConnectionOptions;
  notify: Queue;
  material: Queue;
  membership: Queue;

  onModuleInit() {
    this.connection = new IORedis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
      maxRetriesPerRequest: null,
    });
    this.notify = new Queue(QUEUES.NOTIFY, { connection: this.connection });
    this.material = new Queue(QUEUES.MATERIAL, { connection: this.connection });
    this.membership = new Queue(QUEUES.MEMBERSHIP, { connection: this.connection });
  }

  async enqueueNotify(payload: any, delay?: number) {
    // 重试/退避：瞬时故障（Redis/DB 抖动）不丢关键触达（订阅消息一次性授权，丢了无法补发）；
    // failed 作业默认保留在 Redis，可接 failed 事件告警排查
    await this.notify.add('send', payload, {
      delay,
      removeOnComplete: true,
      attempts: 4,
      backoff: { type: 'exponential', delay: 2000 },
    });
  }

  /** P1 异步化：支付确认后扣耗材入队（由 MaterialWorker 消费）。
   *  重试由队列提供（瞬时 DB/Redis 抖动不丢），耗尽进死信；
   *  另有 job.retryMaterialDeduct 每 3 分钟扫 materialSettled=0 双保险兜底，见对账任务。 */
  async enqueueMembershipPaid(payload: { orderId?: number | null; groupId?: number | null }, opts?: { delay?: number }) {
    await this.membership.add('paid', payload, {
      delay: opts?.delay,
      removeOnComplete: true,
      attempts: 5,
      backoff: { type: 'exponential', delay: 3000 },
    });
  }

  async enqueueMaterialDeduct(orderId: number, opts?: { delay?: number }) {
    await this.material.add('deduct', { orderId }, {
      delay: opts?.delay,
      removeOnComplete: true,
      attempts: 5,
      backoff: { type: 'exponential', delay: 3000 },
    });
  }
}
