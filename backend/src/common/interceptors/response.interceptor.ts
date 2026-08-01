import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    return next.handle().pipe(
      map((data) => {
        const traceId = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
        if (data && typeof data === 'object' && 'code' in data && 'message' in data) {
          return { ...data, traceId };
        }
        return { code: 0, message: 'ok', data: data ?? null, traceId };
      }),
    );
  }
}