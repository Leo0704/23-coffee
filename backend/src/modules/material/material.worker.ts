import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { MaterialService } from './material.service';
import { sendAlert } from '../../common/alert/alert';

// 消费 queue-material 队列：支付确认后的耗材扣减异步执行（支付回调只做最小必要动作、快速回包）。
// 幂等由 deductForOrder 的 materialSettled 0→1 抢占保证，重试安全；
// 重试耗尽留在 Redis（failed 事件留痕），另有 job.retryMaterialDeduct 每 3 分钟兜底扫描，
// 对账任务可扫出仍 materialSettled=0 的已付单告警。
@Injectable()
export class MaterialWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('MaterialWorker');
  private worker?: Worker;
  private connection?: IORedis;

  constructor(private material: MaterialService) {}

  onModuleInit() {
    this.connection = new IORedis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
      maxRetriesPerRequest: null,
    });
    // 队列名与 QueueService 中 QUEUES.MATERIAL 保持一致；重试/退避由入队侧 enqueueMaterialDeduct 提供
    this.worker = new Worker(
      'queue-material',
      async (job) => {
        const { orderId } = job.data || {};
        if (!orderId) return;
        const r = await this.material.deductForOrder(orderId);
        // 订单不存在（ok:false）：永久性缺失，重试无意义，留痕便于排查（不静默吞）
        if (r && r.ok === false) {
          this.logger.warn(`material job: order ${orderId} not found, dropped`);
        }
        // 其余异常（DB 抖动等）自然上抛 → BullMQ 按 attempts/backoff 重试
      },
      { connection: this.connection },
    );
    this.worker.on('failed', (job, err) => {
      this.logger.error(`material job ${job?.id} (orderId=${job?.data?.orderId}) failed after ${job?.attemptsMade} attempts: ${err?.message}`);
      // BullMQ 的 failed 在每次尝试失败时都触发——只在「最后一次尝试也失败（重试耗尽）」才推 webhook，
      // 否则瞬时 DB 抖动会变成「每 job × 尝试次数」的告警风暴，把真告警淹了。
      const maxAttempts = job?.opts?.attempts ?? 1;
      if (job && job.attemptsMade >= maxAttempts) {
        // P1-5：扣料重试耗尽 = 账务隐患（已收款未扣料），推外部 webhook
        void sendAlert('耗材扣减失败', `订单 ${job?.data?.orderId} 扣料任务重试 ${job?.attemptsMade} 次后仍失败：${err?.message}。已有每 3 分钟补跑兑底，若持续失败需人工核对料账`).catch(() => {});
      }
    });
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.connection?.quit();
  }
}
