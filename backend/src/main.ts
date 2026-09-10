// 进程级强制北京时间，保证 Date / cron 与业务日历一致
process.env.TZ = 'Asia/Shanghai';

import { NestFactory, Reflector } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe, Logger } from '@nestjs/common';
import { text, json } from 'express';
import helmet from 'helmet';
import { join } from 'path';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { ApiResponseInterceptor } from './common/interceptors/api-response.interceptor'; // 统一响应包装器
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
// 结构化日志：启动前先建好 pino（否则引导期日志丢 stdout）
import { PinoLoggerService, rootLogger } from './common/logger/logger';

async function bootstrap() {
  // 把 Nest 全部日志（含各模块 new Logger(context) 与框架内部日志）切到 pino：统一 JSON、可分级、可落盘
  Logger.overrideLogger(new PinoLoggerService());
  // CORS 收紧：默认不放开跨域（小程序/同源后台都不需要跨域）；如需跨域从 CORS_ORIGIN 白名单配置
  const corsOrigin = (process.env.CORS_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    {
      cors: corsOrigin.length ? { origin: corsOrigin, credentials: true } : false,
      logger: new PinoLoggerService(),
    },
  );
  // 安全响应头兜底（helmet v8 默认不含 CSP，避免误伤同源后台/静态资源；nginx 层另有同源头，双保险）
  app.use(helmet());
  app.setGlobalPrefix('api/v1');
  // 流量经 nginx 反代，信任第一层代理让 req.ip 取到真实访客 IP（限流按 IP 计数依赖它）
  app.set('trust proxy', 1);
  app.useGlobalPipes(
    new ValidationPipe({
      // 只保留 DTO 里显式声明过的字段，多传的（如 role）一律丢弃，防提权
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new ApiResponseInterceptor()); // 统一返回格式 {code: 200, message: 'success', data, traceId}
  // 微信支付回调发送的是 XML（text/xml），单独用文本解析器接收原始 XML 字符串
  app.use(text({ type: ['text/xml', 'application/xml'] }));
  // JSON body 上限对齐上传声明的 10MB（Nest 默认 ≈100KB，base64 图 >~75KB 必失败且被吞成 200）
  app.use(json({ limit: '10mb' }));
  // 暴露 uploads 目录为静态资源（/uploads/xxx）
  app.useStaticAssets(join(process.cwd(), 'uploads'), { prefix: '/uploads' });
  const reflector = app.get(Reflector);
  // 从容器取出 guard（保证 RedisService 被正确注入）
  app.useGlobalGuards(app.get(JwtAuthGuard));

  const port = process.env.APP_PORT || 3000;
  await app.listen(port, '0.0.0.0');
  rootLogger.info({ port, url: `http://0.0.0.0:${port}/api/v1` }, '23-coffee backend listening');
}

bootstrap();