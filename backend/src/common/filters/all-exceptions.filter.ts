import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Request, Response } from 'express';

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

    const traceId = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;

    if (code >= 10000) {
      this.logger.error(`[${traceId}] ${req.method} ${req.url} -> ${code} ${message}`, exception?.stack);
    }

    // 业务错误（BizError/HttpException）用其真实状态码；未知异常保持 200 兜底
    const status = exception instanceof HttpException ? exception.getStatus() : 200;
    res.status(status).json({ code, message, data, traceId });
  }
}