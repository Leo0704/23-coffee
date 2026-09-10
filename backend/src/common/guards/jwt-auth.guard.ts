import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { verifyToken } from '../utils/jwt';
import { BizError } from '../exceptions/biz-error.exception';
import { ErrorCode } from '../enums/error-code.enum';
import { RedisService } from '../redis/redis.service';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private reflector: Reflector, private redis: RedisService) {}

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
      const session = await this.redis.get(sessionKey);
      if (!session || session !== token) throw new BizError(ErrorCode.JWT_INVALID);
      req.user = { id: payload.uid, openid: payload.openid, role: payload.role, scope: payload.scope };
      return true;
    } catch {
      throw new BizError(ErrorCode.JWT_INVALID);
    }
  }
}
