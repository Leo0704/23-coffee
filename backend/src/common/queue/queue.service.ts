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
    await this.notify.add('send', payload, { delay, removeOnComplete: true });
  }
}
