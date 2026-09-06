/**
 * e2e 测试用的 LoggerService：测试过程中把 Nest 内部日志静音，
 * 只保留测试自身的输出（测试失败时打印的 context/错误由测试框架处理）。
 */
import { LoggerService } from '@nestjs/common';

export class SilentLogger implements LoggerService {
  log() {}
  error() {}
  warn() {}
  debug() {}
  verbose() {}
  fatal() {}
}
