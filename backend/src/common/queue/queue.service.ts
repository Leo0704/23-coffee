import { Injectable, OnModuleInit } from '@nestjs/common';
import { Queue, Worker, QueueEvents, ConnectionOptions } from 'bullmq';
import IORedis from 'ioredis';

const QUEUES = {
  NOTIFY: 'queue-notify',
};

@Injectable()
export class QueueService implements OnModuleInit {
  private connection: ConnectionOptions;
  notify: Queue;

  onModuleInit() {
    this.connection = new IORedis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
      maxRetriesPerRequest: null,
    });
    this.notify = new Queue(QUEUES.NOTIFY, { connection: this.connection });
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
}
