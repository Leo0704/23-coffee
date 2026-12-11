import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { RedisService } from '../redis/redis.service';
import { ErrorCode } from '../enums/error-code.enum';
import { getLogger } from '../logger/logger';

// 全局限流：同一 IP 每分钟最多 60 次请求，防登录爆破 / 下单刷单 / 回调重放
const LIMIT = 60;
// 敏感路由（登录/绑手机/后台登录）：更严的独立小池，CGNAT 下也不给爆破留余地
const SENSITIVE_LIMIT = 10;
// 公开 GET（菜单/分类/商品详情/探活）：未登录可刷、每次打 2~3 次库，给宽松独立池防查询洪水，
// 又不误伤同店 WiFi 下多个顾客共用一个出口 IP 的正常浏览（60/分钟对 NAT 后一店人太紧）
const PUBLIC_GET_LIMIT = 600;
const PUBLIC_GET_PATTERNS = ['/shops/', '/products/', '/categories', '/health'];
const WINDOW_SECONDS = 60;
const SENSITIVE_PATTERNS = ['/auth/login', '/auth/dev-login', '/admin/auth/login', '/users/me/phone'];
const log = getLogger('RateLimit');

@Injectable()
export class RateLimitMiddleware implements NestMiddleware {
  constructor(private redis: RedisService) {}

  async use(req: Request, res: Response, next: NextFunction) {
    // 判定要用「完整路径去掉查询串」：原来直接用 originalUrl，它含 ?query ——
    // 任何接口只要挂上 `?x=internal/payment/wx-callback` 就会命中豁免、连计数都不做，
    // 全局限流被绕过。
    // （用 req.path 效果相同：它本身就不含查询串；这里统一用 originalUrl 派生，
    //   因为 originalUrl 不会被挂载点改写。）
    const path = (req.originalUrl || req.url || '').split('?')[0];
    // 微信支付回调不能限流：高峰重试会被 429，且微信要 XML 不是 JSON
    if (path.includes('internal/payment/wx-callback')) return next();
    // 非公开 GET（登录态列表/详情等）不在此计数：已有鉴权 + 上游登录态，洪水面主要在公开读接口
    const publicGet = req.method === 'GET' && PUBLIC_GET_PATTERNS.some((p) => path.includes(p));
    if (req.method === 'GET' && !publicGet) return next();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const minute = Math.floor(Date.now() / 1000 / WINDOW_SECONDS);
    const sensitive = SENSITIVE_PATTERNS.some((p) => path.includes(p));
    const limit = sensitive ? SENSITIVE_LIMIT : publicGet ? PUBLIC_GET_LIMIT : LIMIT;
    const key = `rl:${sensitive ? 's:' : publicGet ? 'p:' : ''}${ip}:${minute}`;
    try {
      const count = await this.redis.incr(key);
      if (count === 1) await this.redis.raw.expire(key, WINDOW_SECONDS * 2);
      if (count > limit) {
        // 与 TraceMiddleware 一致：响应体带 traceId（traceId 已挂到 req）
        const traceId = req.traceId || '';
        res.status(429).json({ code: ErrorCode.TOO_MANY_REQUESTS, message: '请求过于频繁，请稍后再试', data: null, traceId });
        return;
      }
    } catch (e: any) {
      // 限流是保护，不是主链路。Redis 挂了如果把所有 POST 打成 500，下单和登录会一起停。
      // 登录守卫对同类故障回 503；这里放行，避免一次缓存故障变成全站不能下单。
      log.error({ err: e?.message || e, path }, '限流计数失败，放行本次请求');
    }
    next();
  }
}
