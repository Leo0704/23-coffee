import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue, ConnectionOptions } from 'bullmq';
import IORedis from 'ioredis';
import { getLogger } from '../logger/logger';

const QUEUES = {
  NOTIFY: 'queue-notify',
};

@Injectable()
export class QueueService implements OnModuleInit, OnModuleDestroy {
  private connection: ConnectionOptions;
  notify: Queue;

  private readonly logger = getLogger('Queue');

  onModuleInit() {
    this.connection = new IORedis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
      maxRetriesPerRequest: null,
    });
    // ioredis 的 error 事件无人接会抛错打崩进程；队列连接断开只记日志（BullMQ 自身会重连/重试）
    (this.connection as any).on?.('error', (e: any) => this.logger.warn({ err: e?.message || e }, 'queue redis connection error'));
    this.notify = new Queue(QUEUES.NOTIFY, { connection: this.connection });
  }

  async onModuleDestroy() {
    try { await this.notify?.close(); } catch { /* ignore */ }
    try { await (this.connection as any)?.quit?.(); } catch { /* ignore */ }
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
      // 同一订单同一事件去重后入队：上游重复 enqueue（重试/补跑）时 BullMQ 按 jobId 返回已有作业，不重复投递。
      // jobId 不能含冒号（Redis key 分隔符），用连字符拼；无 orderId 的事件不去重。
      const jobId = payload?.orderId
        ? `notify-${String(payload.type || 'evt').replace(/[^\w-]/g, '')}-${payload.orderId}-${payload.userId || 0}`
        : undefined;
      await this.notify.add('send', payload, {
        delay,
        ...(jobId ? { jobId } : {}),
        removeOnComplete: true,
        attempts: 4,
        backoff: { type: 'exponential', delay: 2000 },
      });
    } catch (e: any) {
      this.logger.error({ err: e?.message || e, payload }, 'enqueueNotify 入队失败（该条通知已丢弃）');
    }
  }
}
