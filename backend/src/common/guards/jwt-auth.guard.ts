import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ServiceUnavailableException } from '@nestjs/common';
import { Request } from 'express';
import { verifyToken } from '../utils/jwt';
import { BizError } from '../exceptions/biz-error.exception';
import { ErrorCode } from '../enums/error-code.enum';
import { RedisService } from '../redis/redis.service';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { getLogger } from '../logger/logger';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private reflector: Reflector, private redis: RedisService) {}

  private readonly logger = getLogger('JwtAuthGuard');

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const auth = req.headers['authorization'] || '';
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    if (!token) throw new BizError(ErrorCode.JWT_INVALID);
    try {
      const payload = verifyToken(token);
      // 校验会话仍在 Redis 中：退出登录会删除 session，旧凭证立即失效（防止假退出）
      // 管理后台凭证用独立会话键（session:admin:），与小程序会话分开，互不顶号
      const sessionKey = payload.scope === 'admin' ? `session:admin:${payload.uid}` : `session:${payload.uid}`;
      let session: string | null = null;
      try {
        session = await this.redis.get(sessionKey);
      } catch (e: any) {
        // Redis 故障 ≠ 凭证无效。若把它当成 401，一次 Redis 抖动会让全体在线用户被
        // 小程序强制登出（客户端收到 401 会删本地 token），同时日志里只看得到一堆「令牌无效」。
        // 会话校验失败才该 401，基础设施故障应当 503，让客户端按「稍后重试」处理。
        this.logger.error({ err: e?.message }, '会话校验失败：Redis 不可用');
        throw new ServiceUnavailableException({ ok: false });
      }
      if (!session || session !== token) throw new BizError(ErrorCode.JWT_INVALID);
      req.user = { id: payload.uid, openid: payload.openid, role: payload.role, scope: payload.scope };
      return true;
    } catch (e: any) {
      if (e instanceof ServiceUnavailableException) throw e;
      throw new BizError(ErrorCode.JWT_INVALID);
    }
  }
}
