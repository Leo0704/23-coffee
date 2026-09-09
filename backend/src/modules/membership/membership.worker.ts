import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { MembershipService } from './membership.service';

@Injectable()
export class MembershipWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('MembershipWorker');
  private worker?: Worker;
  private connection?: IORedis;

  constructor(private membership: MembershipService) {}

  onModuleInit() {
    this.connection = new IORedis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
      maxRetriesPerRequest: null,
    });
    this.worker = new Worker(
      'queue-membership',
      async (job) => {
        const { orderId, groupId } = job.data || {};
        if (!orderId && !groupId) return;
        await this.membership.fulfillFromJob({ orderId, groupId });
      },
      { connection: this.connection },
    );
    this.worker.on('failed', (job, err) => {
      this.logger.error(`membership job ${job?.id} failed after ${job?.attemptsMade}: ${err?.message}`);
    });
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.connection?.quit();
  }
}
