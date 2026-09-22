import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Request, Response } from 'express';
import { BizError } from '../exceptions/biz-error.exception';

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

    // 统一返回结构：{ code, message, data, traceId }
    let response: {
      code: number;
      message: string;
      data: any;
      traceId: string;
    };

    if (exception instanceof BizError || exception instanceof HttpException) {
      // ✅ BizError / HttpException：使用其内置字段
      const body = exception.getResponse() as any;
      // Nest 的 ValidationPipe 把 message 抛成**数组**（['xxx must be a string', ...]），
      // 直接下发会破坏「message 是字符串」的响应契约：小程序侧 wx.showToast({title: 数组})
      // 会显示不出来甚至报参数错，用户表现为「点了没反应」。统一拍平成一句。
      const rawMsg = body?.message ?? exception.message;
      response = {
        code: body?.code ?? exception.getStatus(),
        message: Array.isArray(rawMsg) ? rawMsg.join('；') : rawMsg,
        data: body?.data ?? null,
        traceId: '', // 稍后填充
      };
    } else if (exception && typeof exception === 'object' && 'code' in exception && 'meta' in exception) {
      // ⚠️ Prisma 错误或其他自定义对象
      response = {
        code: 90002,
        message: '数据库异常',
        data: null,
        traceId: '',
      };
    } else {
      // ❌ 未知异常（原生 Error 等）
      response = {
        code: 10007, // INTERNAL_SERVER_ERROR
        // 固定文案，不把内部错误原文回给客户端：Prisma 初始化失败会带出容器内
        // 主机名/端口（Can't reach database server at mysql:3306），ioredis/axios
        // 的原文也会泄露内网拓扑。原文只进下面的日志。
        message: '服务器内部错误',
        data: null,
        traceId: '',
      };
    }

    // 同一请求的 traceId：中间件已在 req 上挂好；缺省（理论上不会）才兜底生成
    const traceId = req.traceId || this.generateTraceId();
    response.traceId = traceId;

    // 结构化日志记录
    if (response.code >= 10000) {
      this.logger.error(`[${traceId}] ${req.method} ${req.url} -> ${response.code} ${response.message}`, exception?.stack);
    }

    // 响应头添加 traceId（用于全链路追踪）
    res.set('X-Response-Code', String(response.code));
    // trace 响应头由 TraceMiddleware 统一设置（x-trace-id），此处不再重复设。
    // 曾写 res.set('X-Trance-ID', ...)：拼写笔误（Trance→Trace）且与中间件重复，已删。
    
    // 客户端错误用其真实状态码；未知异常回 500（否则监控/网关判成功，故障静默）
    const status = exception instanceof BizError 
      ? exception.getStatus() 
      : exception instanceof HttpException 
        ? exception.getStatus()
        : 500;
    
    res.status(status).json(response);
  }

  /**
   * 生成追踪 ID（格式：timestamp-random6 位数字）
   */
  private generateTraceId(): string {
    return Date.now().toString(36) + Math.random().toString(36).substr(2, 6);
  }
}
