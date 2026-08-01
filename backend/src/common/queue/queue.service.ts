import { Injectable, OnModuleInit } from '@nestjs/common';
import { Queue, Worker, QueueEvents, ConnectionOptions } from 'bullmq';
import IORedis from 'ioredis';

const QUEUES = {
  NOTIFY: 'queue-notify',
  REFUND: 'queue-refund',
  CAPACITY: 'queue-capacity',
};

@Injectable()
export class QueueService implements OnModuleInit {
  private connection: ConnectionOptions;
  notify: Queue;
  refund: Queue;
  capacity: Queue;

  onModuleInit() {
    this.connection = new IORedis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
      maxRetriesPerRequest: null,
    });
    this.notify = new Queue(QUEUES.NOTIFY, { connection: this.connection });
    this.refund = new Queue(QUEUES.REFUND, { connection: this.connection });
    this.capacity = new Queue(QUEUES.CAPACITY, { connection: this.connection });
  }

  async enqueueNotify(payload: any, delay?: number) {
    await this.notify.add('send', payload, { delay, removeOnComplete: true });
  }

  async enqueueRefund(payload: any, delay?: number) {
    await this.refund.add('process', payload, { delay, removeOnComplete: true });
  }

  async enqueueCapacityRebuild(payload: any, delay?: number) {
    await this.capacity.add('rebuild', payload, { delay, removeOnComplete: true });
  }
}