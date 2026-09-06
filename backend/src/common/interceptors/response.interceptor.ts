import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

/**
 * 统一响应包装。traceId 复用 TraceMiddleware 在请求进入时生成的
 * （req.traceId / 响应头 x-trace-id 同源），不再各自随机生成。
 */
@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    const req = ctx.switchToHttp().getRequest();
    const traceId = (req as any).traceId || '';
    return next.handle().pipe(
      map((data) => {
        if (data && typeof data === 'object' && 'code' in data && 'message' in data) {
          return { ...data, traceId };
        }
        return { code: 0, message: 'ok', data: data ?? null, traceId };
      }),
    );
  }
}
