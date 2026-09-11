/**
 * e2e 测试：后端响应码契约 —— 两端必须同批改，否则小程序全线失效。
 *
 * 约定（与小程序 services/api.ts、后台 admin/src/api/index.ts 的常量一一对应）：
 *   1) 成功 === body.code === 200
 *   2) 未登录/登录过期 === 认证类错误码（10002 / 20001 / 20002 / 20003）
 *      api.ts 用它触发"请重新登录 + 跳我的"；各页面用它显示"去登录"而不是"加载失败"
 *
 * 覆盖面分两块：
 *   - 小程序（customer）侧：/categories、/users/me、/orders …（本文件前半）
 *   - 管理后台（admin）侧：/admin/auth/login、/admin/dashboard（本文件后半）
 * 后台这块是补上的：此前只测小程序，导致错误码迁移时"后台漏改"没被 CI 拦住（已发生过一次）。
 *
 * 背景：这是从旧契约（成功 0 / 未登录 10004）整体切换过来的，两端必须同批上线——
 * 本项目已有先例：生产部署方案.md 记的"后端和收银台必须同批上线"是同一类坑。
 *
 * 本测试完全照 main.ts 的接线搭 app（全局过滤器 + 全局响应拦截器 + 全局守卫），
 * 对真实 HTTP 端点发请求，把实际拿到的 code 打出来——不靠读代码推断。
 *
 * 前置条件与 money-lifeline.e2e-spec.ts 相同（独立测试库/Redis，setup-e2e.sh，seed.js）。
 */
import 'reflect-metadata';
import { text } from 'express';
import { Test } from '@nestjs/testing';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';

const request: any = require('supertest');
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ApiResponseInterceptor } from '../src/common/interceptors/api-response.interceptor';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { RedisService } from '../src/common/redis/redis.service';
import { SilentLogger } from './test.logger';
import { signToken } from '../src/common/utils/jwt';
import { RateLimitMiddleware } from '../src/common/middleware/rate-limit.middleware';
import { IdempotencyMiddleware } from '../src/common/middleware/idempotency.middleware';
// eslint-disable-next-line
const { Reflector } = require('@nestjs/core');

let app: INestApplication;
let prisma: PrismaService;
let redis: any;
let ctxId = 0;

// 打一张表出来，把真实 code 摆在明面上
const seen: string[] = [];
function record(label: string, body: any, status: number) {
  const line = `${label.padEnd(34)} HTTP ${String(status).padEnd(4)} code=${String(body?.code).padEnd(6)} message=${body?.message}`;
  seen.push(line);

  console.log('\n' + line);
}

describe('响应码契约：小程序依赖的 code=200（成功）/ 2xxxx（未登录）', () => {
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    Logger.overrideLogger(new SilentLogger());
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ApiResponseInterceptor()); // 与 main.ts 一致
    app.use(text({ type: ['text/xml', 'application/xml'] }));
    // 与 main.ts 一致：全局守卫
    app.useGlobalGuards(app.get(JwtAuthGuard));
    await app.init();
    prisma = app.get(PrismaService);
    redis = (app.get(RedisService) as any).raw;
  }, 30000);

  afterAll(async () => {

    console.log('\n===== 实测汇总 =====\n' + seen.join('\n') + '\n====================\n');
    await app?.close();
  });

  async function makeCustomer() {
    ctxId += 1;
    const user = await prisma.user.create({
      data: { openid: `contract-${ctxId}-${Date.now()}`, nickname: '契约测试', invitationCode: `CT${ctxId}${Math.floor(Math.random() * 900 + 100)}` },
    });
    const token = signToken({ uid: user.id, openid: user.openid, role: user.role } as any);
    await redis.set(`session:${user.id}`, token);
    return { user, token };
  }

  it('约定1：成功响应的 code 必须是 200', async () => {
    // 公开接口（不需要登录），最能干净地看出"成功码"是什么
    const res = await request(app.getHttpServer()).get('/api/v1/categories');
    record('GET /categories（公开，成功）', res.body, res.status);
    expect(res.body.code).toBe(200);
  }, 30000);

  it('约定1：登录后的成功响应 code 也必须是 200', async () => {
    const { token } = await makeCustomer();
    const res = await request(app.getHttpServer()).get('/api/v1/users/me').set('Authorization', `Bearer ${token}`);
    record('GET /users/me（带有效 token）', res.body, res.status);
    expect(res.body.code).toBe(200);
  }, 30000);

  it('约定2：没带 token 必须是认证类错误码（20001 JWT_INVALID）', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/users/me');
    record('GET /users/me（无 token）', res.body, res.status);
    expect(res.body.code).toBe(20001);
  }, 30000);

  it('约定2：登录过期（token 有效但会话被清）必须是认证类错误码', async () => {
    const { user, token } = await makeCustomer();
    // 模拟登录过期 / 被踢下线 / 退出登录：删掉 Redis 会话，token 本身仍能验签通过
    await redis.del(`session:${user.id}`);
    const res = await request(app.getHttpServer()).get('/api/v1/users/me').set('Authorization', `Bearer ${token}`);
    record('GET /users/me（登录过期）', res.body, res.status);
    expect(res.body.code).toBe(20001);
  }, 30000);

  it('约定2：token 是坏的也必须是认证类错误码', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/users/me').set('Authorization', 'Bearer not-a-real-token');
    record('GET /users/me（token 损坏）', res.body, res.status);
    expect(res.body.code).toBe(20001);
  }, 30000);

  it('小程序订单页那条请求：未登录时必须是认证类错误码', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/orders');
    record('GET /orders（无 token，订单页）', res.body, res.status);
    expect(res.body.code).toBe(20001);
  }, 30000);

  it('小程序收货地址那条请求：未登录时必须是认证类错误码', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/users/me/addresses');
    record('GET /users/me/addresses（无 token）', res.body, res.status);
    expect(res.body.code).toBe(20001);
  }, 30000);

  it('订单不存在必须是 31001（页面的「订单已删除」靠它判断）', async () => {
    const { token } = await makeCustomer();
    const res = await request(app.getHttpServer()).get('/api/v1/orders/99999999').set('Authorization', `Bearer ${token}`);
    record('GET /orders/99999999（不存在）', res.body, res.status);
    expect(res.body.code).toBe(31001);
  }, 30000);

  // 以下两个中间件「绕过全局过滤器、自己写响应体」，是最容易被迁移遗漏的地方。
  // 用 stub 直接调中间件（不发真实请求，避免污染限流计数/登录锁定状态）。
  it('限流中间件命中时返回 10006（不是旧码 10000）', async () => {
    const stubSvc: any = { incr: async () => 9999, raw: { expire: async () => 1 } };
    const mw: any = new RateLimitMiddleware(stubSvc);
    const req: any = { originalUrl: '/api/v1/orders', ip: '1.2.3.4', traceId: 'rate-trace' };
    let captured: any = null;
    const res: any = {
      statusCode: 200,
      status(c: number) { this.statusCode = c; return this; },
      json(b: any) { captured = { status: this.statusCode, body: b }; return this; },
    };
    await mw.use(req, res, () => { throw new Error('超限时不应放行到 next()'); });
    record('限流命中', captured?.body, captured?.status);
    expect(captured.status).toBe(429);
    expect(captured.body.code).toBe(10006);
  }, 30000);

  it('幂等中间件等待超时返回 10006（不是旧码 10000）', async () => {
    const stubSvc: any = {
      raw: { set: async (): Promise<null> => null, del: async (): Promise<number> => 1 }, // 抢锁失败
      get: async (): Promise<null> => null,              // 轮询拿不到结果
      set: async (): Promise<void> => {},
    };
    const mw: any = new IdempotencyMiddleware(stubSvc);
    const req: any = { header: () => 'contract-key', headers: {}, ip: '1.2.3.4', body: {}, traceId: 'idem-trace' };
    let captured: any = null;
    const res: any = {
      statusCode: 200,
      status(c: number) { this.statusCode = c; return this; },
      json(b: any) { captured = { status: this.statusCode, body: b }; return this; },
    };
    // 把 500ms 轮询间隔压成 0，否则要真等 30 秒
    const origSetTimeout = global.setTimeout;
    (global as any).setTimeout = (fn: any) => { fn(); return 0; };
    try {
      await mw.use(req, res, () => {});
    } finally {
      (global as any).setTimeout = origSetTimeout;
    }
    record('幂等等待超时', captured?.body, captured?.status);
    expect(captured.status).toBe(429);
    expect(captured.body.code).toBe(10006);
  }, 30000);

  // ================= 管理后台（admin）契约 =================
  // 后台前端 admin/src/api/index.ts 与小程序依赖同一套码：成功 200、认证类 2xxxx。
  // 这组断言就是让"后台漏改"在 CI 当场变红——此前只覆盖小程序，后台被漏掉过一次。

  async function makeAdmin() {
    const shop = await prisma.shop.findFirst({ where: { status: 1 } });
    const uid = shop?.bakerId || 1;
    const token = signToken({ uid, openid: 'admin', role: 2, scope: 'admin' } as any);
    await redis.set(`session:admin:${uid}`, token);
    return { uid, token };
  }

  it('后台登录成功必须是 200（后台拦截器按 200 判成功）', async () => {
    const password = process.env.ADMIN_TEST_PASSWORD || 'admin';
    const res = await request(app.getHttpServer())
      .post('/api/v1/admin/auth/login')
      .send({ username: process.env.ADMIN_USER || 'admin', password });
    record('POST /admin/auth/login（正确密码）', res.body, res.status);
    expect(res.body.code).toBe(200);
    expect(res.body.data?.token).toBeTruthy();
  }, 30000);

  it('后台未登录必须是认证类错误码 20001（误用 10004 会让后台「假掉线」）', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/admin/dashboard');
    record('GET /admin/dashboard（无 token）', res.body, res.status);
    // 10004 现为「资源不存在」，绝不是认证码
    expect(res.body.code).toBe(20001);
  }, 30000);

  it('后台带管理员 token 的成功响应必须是 200', async () => {
    const { token } = await makeAdmin();
    const res = await request(app.getHttpServer())
      .get('/api/v1/admin/dashboard')
      .set('Authorization', `Bearer ${token}`);
    record('GET /admin/dashboard（管理员 token）', res.body, res.status);
    expect(res.body.code).toBe(200);
  }, 30000);

  it('后台密码错误必须返回认证类错误码（登录失败要能提示、不能被当成掉线）', async () => {
    // 先清失败计数：连跑多轮会触发账户锁定（5 次锁 15 分钟），导致断言漂移
    const keys = await redis.keys('admin:fail:*');
    if (keys.length) await redis.del(...keys);
    const res = await request(app.getHttpServer())
      .post('/api/v1/admin/auth/login')
      .send({ username: process.env.ADMIN_USER || 'admin', password: 'definitely-wrong-password' });
    record('POST /admin/auth/login（错误密码）', res.body, res.status);
    expect(res.body.code).toBe(20001);
  }, 30000);

  it('实测摘要（永远通过，只为把真实 code 打出来）', () => {

    console.log('\n' + seen.join('\n'));
    expect(seen.length).toBeGreaterThan(0);
  });
});
