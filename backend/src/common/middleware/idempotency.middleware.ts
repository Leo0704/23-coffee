import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { RedisService } from '../redis/redis.service';
import { decodeToken } from '../utils/jwt';

@Injectable()
export class IdempotencyMiddleware implements NestMiddleware {
  constructor(private redis: RedisService) {}

  async use(req: Request, res: Response, next: NextFunction) {
    const key = req.header('Idempotency-Key');
    if (!key) return next();
    // 缓存键带上用户身份：不同用户用同一个 key 不会串到别人的响应
    // （JWT 守卫在中间件之后运行，这里直接从 Authorization 解 uid；解析失败按匿名处理）
    const auth = req.headers['authorization'] || '';
    const token = String(auth).replace(/^Bearer\s+/i, '').trim();
    let uid = 'anon';
    if (token) {
      const payload = decodeToken(token);
      if (payload?.uid != null) uid = String(payload.uid);
    }
    // 非 JWT 格式的 token 解不出来，退化为整个 token 做命名空间，仍不与他人串键
    if (uid === 'anon' && token) uid = `t:${token.slice(0, 32)}`;
    const cacheKey = `idem:${uid}:${key}`;

    // SET NX 抢占：并发同 key 第二个请求等待首个结果，而不是同时穿透执行
    const lockKey = `${cacheKey}:lock`;
    const got = await this.redis.raw.set(lockKey, '1', 'EX', 30, 'NX');
    if (!got) {
      // 别的相同请求正在执行：轮询等它的缓存结果
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const cached = await this.redis.get(cacheKey);
        if (cached) {
          res.status(200).json(JSON.parse(cached));
          return;
        }
      }
      res.status(429).json({ code: 10000, message: '请求处理中，请稍后再试' });
      return;
    }

    const cached = await this.redis.get(cacheKey);
    if (cached) {
      await this.redis.raw.del(lockKey);
      res.status(200).json(JSON.parse(cached));
      return;
    }
    const originalJson = res.json.bind(res);
    res.json = (body: any) => {
      if (res.statusCode === 200) {
        this.redis.set(cacheKey, JSON.stringify(body), 300).finally(() => {
          this.redis.raw.del(lockKey);
        });
      } else {
        // 失败响应不缓存，释放锁让客户端重试
        this.redis.raw.del(lockKey);
      }
      return originalJson(body);
    };
    next();
  }
}

