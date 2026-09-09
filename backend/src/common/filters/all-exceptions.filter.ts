import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Request, Response } from 'express';

/**
 * 全局异常过滤器。traceId 复用 TraceMiddleware 生成的（req.traceId），
 * 与响应头 x-trace-id / 正常响应的 traceId 同源 → 一条请求全链路可串。
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exception');

  catch(exception: any, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    let code = 10000;
    let message = '网络开小差了';
    let data: any = null;

    if (exception instanceof HttpException) {
      const body = exception.getResponse() as any;
      if (typeof body === 'object' && body !== null) {
        code = body.code ?? exception.getStatus();
        message = body.message ?? exception.message;
        data = body.data ?? null;
      } else {
        code = exception.getStatus();
        message = String(body);
      }
    } else if (exception && typeof exception === 'object' && 'code' in exception && 'meta' in exception) {
      code = 90002;
      message = '数据库异常';
    }

    // 同一请求的 traceId：中间件已在 req 上挂好；缺省（理论上不会）才兜底生成
    const traceId = req.traceId || '';

    if (code >= 10000) {
      this.logger.error(`[${traceId}] ${req.method} ${req.url} -> ${code} ${message}`, exception?.stack);
    }

    // 业务错误（BizError/HttpException）用其真实状态码；未知异常回 500（否则监控/网关判成功，故障静默）
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    res.status(status).json({ code, message, data, traceId });
  }
}
