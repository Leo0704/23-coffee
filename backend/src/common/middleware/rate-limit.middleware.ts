import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { RedisService } from '../redis/redis.service';

// 全局限流：同一 IP 每分钟最多 60 次请求，防登录爆破 / 下单刷单 / 回调重放
const LIMIT = 60;
const WINDOW_SECONDS = 60;

@Injectable()
export class RateLimitMiddleware implements NestMiddleware {
  constructor(private redis: RedisService) {}

  async use(req: Request, res: Response, next: NextFunction) {
    const url = req.originalUrl || req.url || '';
    // 微信支付回调不能限流：高峰重试会被 429，且微信要 XML 不是 JSON
    if (url.includes('internal/payment/wx-callback')) return next();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const minute = Math.floor(Date.now() / 1000 / WINDOW_SECONDS);
    const key = `rl:${ip}:${minute}`;
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.raw.expire(key, WINDOW_SECONDS * 2);
    if (count > LIMIT) {
      // 与 ResponseInterceptor 一致：响应体带 traceId（Trace 中间件已把 traceId 挂到 req）
      const traceId = (req as any).traceId || '';
      res.status(429).json({ code: 10000, message: '请求过于频繁，请稍后再试', data: null, traceId });
      return;
    }
    next();
  }
}
