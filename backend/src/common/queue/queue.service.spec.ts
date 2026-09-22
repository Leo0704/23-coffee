/**
 * 单测：QueueService.enqueueNotify 必须自己吞掉入队失败。
 *
 * 为什么必须如此：它在 9 个业务调用点全是「发了就不管」的游离调用（不 await、不 catch）。
 * 一旦让 Promise reject，Node 会以「未处理的 Promise 错误」直接终止进程 ——
 * 一个可降级的依赖（Redis）故障就变成了全站停摆。这条用例就是拦住它再变回去。
 */
import { QueueService } from './queue.service';

describe('QueueService.enqueueNotify', () => {
  it('队列/Redis 挂掉时不抛错（否则是未处理的 Promise → 进程退出）', async () => {
    const svc = new QueueService();
    (svc as any).notify = { add: () => Promise.reject(new Error('redis down')) };
    await expect(svc.enqueueNotify({ type: 'order-created', orderId: 1 })).resolves.toBeUndefined();
  });

  it('正常情况下把 payload 交给队列（队列名与重试策略不变）', async () => {
    const svc = new QueueService();
    const added: any[] = [];
    (svc as any).notify = {
      add: (name: string, payload: any, opts: any) => {
        added.push({ name, payload, opts });
        return Promise.resolve();
      },
    };
    await svc.enqueueNotify({ type: 'order-created', orderId: 7 }, 1000);
    expect(added.length).toBe(1);
    expect(added[0].name).toBe('send');
    expect(added[0].payload).toEqual({ type: 'order-created', orderId: 7 });
    expect(added[0].opts).toMatchObject({ attempts: 4, delay: 1000, removeOnComplete: true });
  });
});
