/**
 * 结构化日志（pino）：全部日志输出 JSON（time/level/msg/context/...），
 * 生产可落盘、可按 level 过滤、可接日志采集（如接 ELK/Loki/告警）。
 *
 * - 全局单例：pino 实例进程内唯一，避免并发写文件错乱。
 * - 级别默认 info，可用 LOG_LEVEL 覆盖；生产建议 info（error/warn 必留）。
 * - NODE_ENV=development / 非生产：走 pino-pretty 人类可读输出（本地看日志方便）。
 * - 可选落盘：配置 LOG_DIR 时，error/warn 追加写 <LOG_DIR>/error.log，全量写 <LOG_DIR>/app.log
 *   （pino 多流 destination，用 pino.destination 同步 fd，多进程场景也可用 pino.destination({sync:false})）
 */
import pino, { Logger } from 'pino';
import { LoggerService } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import * as fs from 'fs';
import * as path from 'path';

/**
 * 请求级上下文：中间件在请求进入时写入 { traceId }，
 * pino mixin 在每个日志调用时读它 → 同一请求的所有日志自动带 traceId。
 * AsyncLocalStorage 保证异步回调（await/定时器）里也能读到，不依赖手动传参。
 */
export const als = new AsyncLocalStorage<{ traceId: string }>();

// 生成 traceId：时间戳+随机，与响应体的 traceId 同源
export function genTraceId(): string {
  return `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
}

/** 读当前请求的 traceId（无请求上下文时返回空） */
export function currentTraceId(): string {
  return als.getStore()?.traceId || '';
}

const isProd = process.env.NODE_ENV === 'production';
const level = process.env.LOG_LEVEL || (isProd ? 'info' : 'debug');

// 可选：把日志落盘到 LOG_DIR（生产建议配 /app/logs）
// ⚠️ 落盘不用 pino.transport/pino-roll（worker 线程写文件）：thread-stream 在 Node 22.23
// 的 worker 环境下崩（RangeError: targetStart out of range，2026-10-15 线上实测），
// 改用 SonicBoom 直写 + 每天换文件名（date-break）。
import SonicBoom from 'sonic-boom';

const logDir = process.env.LOG_DIR;

// 按天滚动的 SonicBoom 工厂：文件名带当前日期，跨天自动切新文件
const mkDaily = (logDir: string, file: string) => {
  let currentDay = '';
  let stream: SonicBoom | undefined;
  const open = () => {
    const day = new Date().toISOString().slice(0, 10); // YYYY-MM-DD（UTC）
    if (day === currentDay && stream) return stream;
    currentDay = day;
    try { stream?.end(); } catch { /* 忽略旧流关闭错误 */ }
    stream = new SonicBoom({ dest: path.join(logDir, `${file}.${day}.log`), mkdir: true });
    return stream;
  };
  const wrapper: pino.DestinationStream = {
    write(s: string) {
      // 跨天检测放在 write 里，pino 每条日志都会经过这里
      const day = new Date().toISOString().slice(0, 10);
      if (day !== currentDay) open();
      stream!.write(s);
    },
  };
  open();
  return wrapper;
};

let dailyApp: pino.DestinationStream | undefined;
let dailyErr: pino.DestinationStream | undefined;
if (logDir) {
  try {
    fs.mkdirSync(logDir, { recursive: true });
    dailyApp = mkDaily(logDir, 'app');
    dailyErr = mkDaily(logDir, 'error');
  } catch (e) {
    // 落盘失败不应阻断启动：退回只打 stdout，保证服务可用
    console.error('[logger] 无法创建日志目录，跳过落盘:', (e as Error)?.message);
  }
}

function buildStreams() {
  if (dailyApp && dailyErr) {
    // 多流：全量写 app.log；warn 及以上双写 error.log（便于只盯错误）；
    // 同时保留 stdout JSON —— docker compose logs -f 依赖它，落盘与容器日志双保险
    return pino.multistream([
      { level: 'debug', stream: dailyApp },
      { level: 'warn', stream: dailyErr },
      { level: 'debug', stream: process.stdout },
    ]);
  }
  if (!isProd) {
    // 本地开发：pretty 输出
    return pino.transport({
      target: 'pino-pretty',
      options: { translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' },
    });
  }
  return undefined; // 生产默认：stdout JSON
}

export function createRootLogger(): Logger {
  const streams = buildStreams();
  const opts = {
    level,
    base: { app: '23coffee-backend', env: process.env.NODE_ENV || 'development' },
    // 非生产时时间用本地可读格式，生产统一 ISO
    timestamp: pino.stdTimeFunctions.isoTime,
    // 每个日志调用实时读 ALS：有请求上下文则自动带 traceId（child 经原型链继承此 mixin）
    mixin: () => {
      const t = als.getStore()?.traceId;
      return t ? { traceId: t } : {};
    },
  };
  // pino 10 的 stream 必须作为独立第二参数传入（放进 options 里会被静默忽略）
  if (streams) return pino(opts, streams as any);
  return pino(opts);
}

// 进程级单例（模块缓存保证）
export const rootLogger: Logger = createRootLogger();

/**
 * NestJS LoggerService 适配器：把 Nest 内置 logger（Logger.log/error/warn/debug/verbose）
 * 与所有 `new Logger(ctx)` 的实例日志都转到 pino，统一 JSON。
 * context 作为 logger 的第二个参数（Nest 约定），映射为 pino 的 { context } 字段。
 */
export class PinoLoggerService implements LoggerService {
  private readonly logger: Logger = rootLogger;

  log(message: any, ...optionalParams: any[]) {
    const { msg, context } = this.parse(message, optionalParams);
    this.logger.info({ context }, msg);
  }
  error(message: any, ...optionalParams: any[]) {
    const { msg, context } = this.parse(message, optionalParams);
    const rest = optionalParams.filter((p) => p !== context);
    // Nest 惯例：error(msg, stack) / error(msg, {..}, context) / error(errObj)
    const stack = rest.find((p) => typeof p === 'string' && p.includes('\n')) || rest.find((p) => typeof p === 'string');
    const meta = rest.find((p) => p && typeof p === 'object') as Record<string, unknown> | undefined;
    // message 本身就是 Error（带 stack）时补上
    const ownStack = message instanceof Error ? message.stack : undefined;
    this.logger.error(
      {
        context,
        ...(ownStack ? { err: { message: msg, stack: ownStack } } : {}),
        ...(stack ? { err: { message: msg, stack } } : {}),
        ...(meta || {}),
      },
      msg,
    );
  }
  warn(message: any, ...optionalParams: any[]) {
    const { msg, context } = this.parse(message, optionalParams);
    this.logger.warn({ context }, msg);
  }
  debug(message: any, ...optionalParams: any[]) {
    const { msg, context } = this.parse(message, optionalParams);
    this.logger.debug({ context }, msg);
  }
  verbose(message: any, ...optionalParams: any[]) {
    const { msg, context } = this.parse(message, optionalParams);
    this.logger.trace({ context }, msg);
  }
  fatal(message: any, ...optionalParams: any[]) {
    const { msg, context } = this.parse(message, optionalParams);
    this.logger.fatal({ context }, msg);
  }

  private parse(message: any, optionalParams: any[]) {
    // Nest 的 optionalParams 末尾常带 context（字符串）；也可能 error(msg, stack)。
    // 判定：看起来像堆栈（含换行/以 at 开头）的字符串不是 context。
    const params = [...optionalParams];
    let context = '';
    const last = params[params.length - 1];
    if (typeof last === 'string') {
      const isStackLike = last.includes('\n') || /^\s*at /.test(last);
      if (!isStackLike && params.length >= 1) {
        context = last;
        params.pop();
      }
    }
    let msg = message;
    if (message && typeof message === 'object') {
      try {
        msg = (message as any)?.message ?? JSON.stringify(message);
      } catch {
        msg = String(message);
      }
    }
    return { msg: String(msg ?? ''), context, params };
  }
}

/** 供业务代码直接拿子 logger：logger.error({ orderId, err }, '扣库存失败') */
export function getLogger(context: string): Logger {
  return rootLogger.child({ context });
}
