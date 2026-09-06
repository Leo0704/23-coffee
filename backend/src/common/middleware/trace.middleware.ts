import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { als, genTraceId } from '../logger/logger';

/**
 * Trace 中间件（最早执行）：
 * - 请求进来：接受客户端透传的 x-trace-id，否则自己生成一个
 * - 用 AsyncLocalStorage 存进请求上下文 → 该请求后续所有日志自动带 traceId
 * - 回写响应头 x-trace-id：前端/日志系统能把「请求-响应-日志」串成一条线
 */
@Injectable()
export class TraceMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const incoming = req.header('x-trace-id') || '';
    // 客户端透传的 traceId 做合法性过滤：防脏数据，只允许 8-40 位 [A-Za-z0-9-]
    const traceId =
      incoming && /^[A-Za-z0-9-]{8,40}$/.test(incoming) ? incoming : genTraceId();

    res.setHeader('x-trace-id', traceId);
    // req 上也挂一份，供异常过滤器/响应拦截器取用（与 ALS 同源）
    (req as any).traceId = traceId;

    als.run({ traceId }, () => {
      next();
    });
  }
}
