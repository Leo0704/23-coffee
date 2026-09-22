import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import * as crypto from 'crypto';
import { RedisService } from '../redis/redis.service';
import { ErrorCode } from '../enums/error-code.enum';
import { getLogger } from '../logger/logger';

@Injectable()
export class IdempotencyMiddleware implements NestMiddleware {
  constructor(private redis: RedisService) {}

  private readonly logger = getLogger('Idempotency');

  // 回放缓存的完整响应：把 body 里的 traceId 覆写为当前请求的，保持响应头/体一致
  // （幂等键已保证是同一逻辑请求；覆写后日志仍能凭当前 traceId 串起来）
  private sendCached(res: Response, req: Request, cachedJson: string) {
    const traceId = req.traceId || '';
    let body: any;
    try {
      body = JSON.parse(cachedJson);
    } catch {
      body = { code: ErrorCode.TOO_MANY_REQUESTS, message: '请求处理中，请稍后再试', data: null };
    }
    if (body && typeof body === 'object') body.traceId = traceId;
    res.status(200).json(body);
  }

  async use(req: Request, res: Response, next: NextFunction) {
    const key = req.header('Idempotency-Key');
    if (!key) return next();
    // 命名空间 = 原始 token 的 SHA-256（不解析/不验签 JWT）：
    // 即使攻击者自造任意 uid 的假 token 也编不出别人的命名空间（原来 decode uid 可被伪造串到受害者头上）；
    // 匿名请求按来源 IP 隔离，不再全局共用一个 'anon' 空间串响应。
    const auth = req.headers['authorization'] || '';
    const token = String(auth).replace(/^Bearer\s+/i, '').trim();
    const ns = token
      ? crypto.createHash('sha256').update(token).digest('hex').slice(0, 24)
      // 匿名命名空间混入 body 摘要：NAT 同 IP 下他人不能复用别人的 Idempotency-Key 串到缓存响应
      : `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}:${crypto
          .createHash('sha256')
          .update(JSON.stringify(req.body ?? ''))
          .digest('hex')
          .slice(0, 16)}`;
    // 缓存 key 必须带 method + 路径：只按 ns+key 存，同一个 key 打到别的接口会命中
    // 上一个接口的响应体（把「201 不缓存」修好、缓存真正生效后，这个风险才变得可达）。
    // 路径取「originalUrl 去掉查询串」：与限流中间件同一口径，且不受挂载点改写影响。
    const pathOnly = (req.originalUrl || req.url || '').split('?')[0];
    const cacheKey = `idem:${ns}:${req.method}:${pathOnly}:${key}`;

    // SET NX 抢占：并发同 key 第二个请求等待首个结果，而不是同时穿透执行
    const lockKey = `${cacheKey}:lock`;
    const got = await this.redis.raw.set(lockKey, '1', 'EX', 30, 'NX');
    if (!got) {
      // 别的相同请求正在执行：轮询等它的缓存结果
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const cached = await this.redis.get(cacheKey);
        if (cached) {
          this.sendCached(res, req, cached);
          return;
        }
      }
      const traceId = req.traceId || '';
      res.status(429).json({ code: ErrorCode.TOO_MANY_REQUESTS, message: '请求处理中，请稍后再试', data: null, traceId });
      return;
    }

    const cached = await this.redis.get(cacheKey);
    if (cached) {
      await this.redis.raw.del(lockKey);
      this.sendCached(res, req, cached);
      return;
    }
    const originalJson = res.json.bind(res);
    res.json = (body: any) => {
      // 只有 2xx 才缓存。原来写的是 === 200，而 Nest 对 @Post() 的默认状态码是
      // 201 Created，全项目 56 个 POST 路由没有一个改成 200 → 响应永远不入缓存，
      // 幂等形同虚设（实测：同一个 Idempotency-Key 连发两次会建两张单）。
      if (res.statusCode >= 200 && res.statusCode < 300) {
        // 这两条 Promise 不能裸奔：Redis 报错时若无人接住，就是「未处理的 Promise」
        // → Node 默认直接终止进程（可降级的依赖故障变成全站停摆）。
        this.redis
          .set(cacheKey, JSON.stringify(body), 300)
          .catch((e: any) => this.logger.debug({ err: e?.message }, 'idem cache set failed'))
          .finally(() => {
            this.redis.raw.del(lockKey).catch((): void => undefined);
          });
      } else {
        // 失败响应不缓存，释放锁让客户端重试
        this.redis.raw.del(lockKey).catch((): void => undefined);
      }
      return originalJson(body);
    };
    next();
  }
}

