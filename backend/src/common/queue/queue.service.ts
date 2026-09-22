import { Injectable, OnModuleInit } from '@nestjs/common';
import { Queue, ConnectionOptions } from 'bullmq';
import IORedis from 'ioredis';
import { getLogger } from '../logger/logger';

const QUEUES = {
  NOTIFY: 'queue-notify',
  MATERIAL: 'queue-material',
};

@Injectable()
export class QueueService implements OnModuleInit {
  private connection: ConnectionOptions;
  notify: Queue;
  material: Queue;

  private readonly logger = getLogger('Queue');

  onModuleInit() {
    this.connection = new IORedis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
      maxRetriesPerRequest: null,
    });
    this.notify = new Queue(QUEUES.NOTIFY, { connection: this.connection });
    this.material = new Queue(QUEUES.MATERIAL, { connection: this.connection });
  }

  /** 发订阅消息。
   *
   *  **本方法保证不 reject**：9 个业务调用点全是「发了就不管」的游离调用
   *  （不 await、不 catch），一旦让 Promise reject，Node 会以「未处理的 Promise 错误」
   *  直接终止进程 —— 一个可降级的依赖（Redis）故障就变成了全站停摆。
   *  失败在这里自吞并记日志；如需感知失败，请改用带返回值的接口而不是让本方法抛错。 */
  async enqueueNotify(payload: any, delay?: number) {
    // 重试/退避：瞬时故障（Redis/DB 抖动）不丢关键触达（订阅消息一次性授权，丢了无法补发）；
    // failed 作业默认保留在 Redis，可接 failed 事件告警排查
    try {
      await this.notify.add('send', payload, {
        delay,
        removeOnComplete: true,
        attempts: 4,
        backoff: { type: 'exponential', delay: 2000 },
      });
    } catch (e: any) {
      this.logger.error({ err: e?.message || e, payload }, 'enqueueNotify 入队失败（该条通知已丢弃）');
    }
  }

  /** P1 异步化：支付确认后扣耗材入队（由 MaterialWorker 消费）。
   *  重试由队列提供（瞬时 DB/Redis 抖动不丢），耗尽进死信；
   *  另有 job.retryMaterialDeduct 每 3 分钟扫 materialSettled=0 双保险兜底，见对账任务。 */
  async enqueueMaterialDeduct(orderId: number, opts?: { delay?: number }) {
    await this.material.add('deduct', { orderId }, {
      delay: opts?.delay,
      removeOnComplete: true,
      attempts: 5,
      backoff: { type: 'exponential', delay: 3000 },
    });
  }
}
