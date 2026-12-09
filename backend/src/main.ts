// 进程级强制北京时间，保证 Date / cron 与业务日历一致
process.env.TZ = 'Asia/Shanghai';

import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe, Logger } from '@nestjs/common';
import { json } from 'express';
import helmet from 'helmet';
import { join } from 'path';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { ApiResponseInterceptor } from './common/interceptors/api-response.interceptor'; // 统一响应包装器
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
// 结构化日志：启动前先建好 pino（否则引导期日志丢 stdout）
import { PinoLoggerService, rootLogger } from './common/logger/logger';
// 启动前置校验：生产环境微信参数不合格直接拒启
import { assertProductionEnv } from './common/utils/production-check';

async function bootstrap() {
  // 把 Nest 全部日志（含各模块 new Logger(context) 与框架内部日志）切到 pino：统一 JSON、可分级、可落盘
  Logger.overrideLogger(new PinoLoggerService());
  // 生产环境配置闸门：微信支付参数缺失/仍是占位值时拒绝启动。
  // 这类配置错了不会让进程起不来，只会让顾客付款时失败——必须在启动期就拦下。
  assertProductionEnv();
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
  // JSON body 上限对齐上传声明的 10MB（Nest 默认 ≈100KB，base64 图 >~75KB 必失败且被吞成 200）。
  // verify 里留一份原始报文：微信支付 V3 回调用它验签，一旦被解析成对象就还原不回原样
  // （空格、字段顺序都会变），签名必然对不上。V2 的 XML 回调已随 V3 迁移下线，text 解析器一并移除。
  app.use(
    json({
      limit: '10mb',
      verify: (req: any, _res: any, buf: Buffer) => {
        req.rawBody = buf.toString('utf8');
      },
    }),
  );
  // 暴露 uploads 目录为静态资源（/uploads/xxx）
  //
  // ⚠️ 这两个响应头是必须的，删之前先读：
  //   1) CORS：小程序里 wx.loadFontFace 拉字体属**跨源**请求（Origin 为 https://servicewechat.com）。
  //      实测 iOS/小米即使没有该头也能加载，但**荣耀 / vivo 会静默失败**——字体直接消失，
  //      控制台只留一条 fail 回调，线上极难察觉。
  //   2) 长缓存：字体约 1.1MB 且文件名不变即内容不变；不设缓存会导致每次冷启动重新下载。
  app.useStaticAssets(join(process.cwd(), 'uploads'), {
    prefix: '/uploads',
    setHeaders: (res, filePath) => {
      // 跨域许可：用 * 而不是写死 https://servicewechat.com。
      // 字体是 CORS 子资源（<image> 不是），Origin 对不上就会被渲染层拒掉——
      // 实测写死 servicewechat.com 时：图片正常显示、字体加载失败，症状完全对得上。
      // 开发者工具里渲染层的 Origin 并不是 servicewechat.com，写死必然对不上。
      // 这里只管 /uploads（商品图 + 字体，全是公开静态资源、无隐私数据、不带凭据），
      // 用 * 不构成安全降级；API 与后台的跨域策略仍由上面的 Nest CORS 严格控制。
      res.setHeader('Access-Control-Allow-Origin', '*');
      // Helmet 默认发 Cross-Origin-Resource-Policy: same-origin，对全站生效。
      // 含义是「这个文件只准同源的网页来拿」，而小程序网页身份是 https://servicewechat.com、
      // 字体却在本服务（开发=局域网 IP，生产=api.23isok.online）——跨源。
      // 浏览器（WKWebView/X5）认这个头时会把字体**静默拦掉**：不报错、不触发 fail 回调，
      // 页面直接回退系统字体，线上极难察觉。
      // setHeaders 在 helmet() 之后执行，这里能覆盖掉全局值。
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      if (/\.(woff2?|ttf|otf)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  });
  // 从容器取出 guard（保证 RedisService 被正确注入）
  app.useGlobalGuards(app.get(JwtAuthGuard));
  // 优雅停机：docker stop 发 SIGTERM 时触发各模块 onModuleDestroy
  //（关 worker、断 Prisma/Redis 连接、释放队列锁），而不是被 SIGKILL 硬杀丢在途回调
  app.enableShutdownHooks();

  const port = process.env.APP_PORT || 3000;
  await app.listen(port, '0.0.0.0');
  rootLogger.info({ port, url: `http://0.0.0.0:${port}/api/v1` }, '23-coffee backend listening');
}

bootstrap().catch((err) => {
  rootLogger.error({ err: err?.message || String(err), stack: err?.stack }, 'bootstrap failed, exiting');
  process.exit(1);
});