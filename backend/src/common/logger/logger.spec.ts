/**
 * 纯逻辑单测：PinoLoggerService 适配器——Nest Logger.error(msg, stack, context) 之类
 * 的调用形态能正确拆出 context / stack / meta，避免堆栈被当成 context。
 * 输出走 pino 内存/普通 stream，不落盘。
 */
import { PinoLoggerService } from './logger';

function collect(): { lines: any[]; svc: PinoLoggerService } {
  const lines: any[] = [];
  const { Writable } = require('stream');
  const sink = new Writable({
    write(chunk: Buffer, _enc: any, cb: () => void) {
      lines.push(JSON.parse(chunk.toString()));
      cb();
    },
  });
  const svc = new PinoLoggerService();
  // 偷换底层 logger 指向测试 sink（logger 是私有字段，编译后同名）
  const pino = require('pino');
  (svc as any).logger = pino({ level: 'debug' }, sink);
  return { lines, svc };
}

describe('PinoLoggerService 适配器', () => {
  it('error(msg, stack, context)：stack 与 context 分开', () => {
    const { lines, svc } = collect();
    svc.error('boom', 'Error: boom\n    at fn (file.js:1:1)', 'MyCtx');
    expect(lines).toHaveLength(1);
    expect(lines[0].level).toBe(50);
    expect(lines[0].msg).toBe('boom');
    expect(lines[0].context).toBe('MyCtx');
    expect(lines[0].err?.stack).toContain('at fn');
  });

  it('error(msg, context)：单个字符串参数是 context 不是 stack', () => {
    const { lines, svc } = collect();
    svc.error('oops', 'PaySvc');
    expect(lines[0].context).toBe('PaySvc');
    expect(lines[0].err).toBeUndefined();
  });

  it('log/warn/debug 映射正确级别', () => {
    const { lines, svc } = collect();
    svc.log('hello');
    svc.warn('careful');
    svc.debug('trace1');
    expect(lines.map((l) => l.level)).toEqual([30, 40, 20]);
  });

  it('对象 message 取 message 字段', () => {
    const { lines, svc } = collect();
    svc.error(new Error('对象错误'));
    expect(lines[0].msg).toBe('对象错误');
  });
});
