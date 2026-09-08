import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { als, genTraceId, rootLogger } from '../logger/logger';

/**
 * Trace 中间件（最早执行）：
 * - 请求进来：接受客户端透传的 x-trace-id，否则自己生成一个
 * - 用 AsyncLocalStorage 存进请求上下文 → 该请求后续所有日志自动带 traceId
 * - 回写响应头 x-trace-id：前端/日志系统能把「请求-响应-日志」串成一条线
 * - 响应完成打一条结构化访问日志（method/path/status/耗时），可回答「哪个接口慢/失败率」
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

    // 请求完成日志：不含 body/PII，只记方法/路径/状态/耗时（心跳类路径静默）
    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      rootLogger.info(
        {
          traceId,
          http: {
            method: req.method,
            path: (req as any).route?.path || req.originalUrl?.split('?')[0] || req.path,
            status: res.statusCode,
            durationMs: Math.round(durationMs * 10) / 10,
          },
        },
        'request',
      );
    });

    als.run({ traceId }, () => {
      next();
    });
  }
}
