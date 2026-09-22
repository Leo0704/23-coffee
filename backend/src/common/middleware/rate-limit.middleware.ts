import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { RedisService } from '../redis/redis.service';
import { ErrorCode } from '../enums/error-code.enum';

// 全局限流：同一 IP 每分钟最多 60 次请求，防登录爆破 / 下单刷单 / 回调重放
const LIMIT = 60;
// 敏感路由（登录/绑手机/后台登录）：更严的独立小池，CGNAT 下也不给爆破留余地
const SENSITIVE_LIMIT = 10;
const WINDOW_SECONDS = 60;
const SENSITIVE_PATTERNS = ['/auth/login', '/auth/dev-login', '/admin/auth/login', '/users/me/phone'];

@Injectable()
export class RateLimitMiddleware implements NestMiddleware {
  constructor(private redis: RedisService) {}

  async use(req: Request, res: Response, next: NextFunction) {
    // 判定要用「完整路径但去掉查询串」：
    // - 不能用 originalUrl 原样：它含 ?query，任何接口挂上 `?x=internal/payment/wx-callback`
    //   就能命中豁免、连计数都不做，全局限流被绕过；
    // - 也不能用 req.path：本中间件是通过 forRoutes({path:'*'}) 挂载的，
    //   此处 req.path 已被挂载点改写（实测拿到的是 '/' 而非 /api/v1/...），
    //   会让回调豁免与敏感路由匹配全部失效。
    const path = (req.originalUrl || req.url || '').split('?')[0];
    // 微信支付回调不能限流：高峰重试会被 429，且微信要 XML 不是 JSON
    if (path.includes('internal/payment/wx-callback')) return next();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const minute = Math.floor(Date.now() / 1000 / WINDOW_SECONDS);
    const sensitive = SENSITIVE_PATTERNS.some((p) => path.includes(p));
    const limit = sensitive ? SENSITIVE_LIMIT : LIMIT;
    const key = `rl:${sensitive ? 's:' : ''}${ip}:${minute}`;
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.raw.expire(key, WINDOW_SECONDS * 2);
    if (count > limit) {
      // 与 TraceMiddleware 一致：响应体带 traceId（traceId 已挂到 req）
      const traceId = req.traceId || '';
      res.status(429).json({ code: ErrorCode.TOO_MANY_REQUESTS, message: '请求过于频繁，请稍后再试', data: null, traceId });
      return;
    }
    next();
  }
}
