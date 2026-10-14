/**
 * e2e 测试：堂食桌号（微信桌码扫码点单）。
 *
 * 为什么值得一条独立 e2e：桌号是「顾客扫码 → 落到订单 → 店主在后台看到」的跨层链路，
 * 中间任何一层漏传都会静默失败（顾客照常下单成功，只是店主不知道是哪桌的）。
 * 单测覆盖不到 DTO 白名单、serveType 分支、后台装饰这些环节。
 *
 * 前置：同 money-lifeline（独立测试库 3307 / 测试 Redis 6380，先跑 setup-e2e.sh）。
 */
import 'reflect-metadata';
import { json as expressJson } from 'express';
import { Test } from '@nestjs/testing';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';

const request: any = require('supertest');
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ApiResponseInterceptor } from '../src/common/interceptors/api-response.interceptor';
import { SilentLogger } from './test.logger';
import { truncateAll } from './db-clean';
import { RedisService } from '../src/common/redis/redis.service';
import { installRawBodyParser } from './wx-v3-test-utils';
import { aesEncrypt, hashPhone } from '../src/common/utils/crypto';

let app: INestApplication;
let prisma: PrismaService;
let redisCli: any;
let ctxId = 0;

async function makeContext(tableCount: number) {
  ctxId += 1;
  const baker = await prisma.user.create({
    data: { openid: `dine-baker-${ctxId}-${Date.now()}`, role: 1, invitationCode: `DB${ctxId}${Math.floor(Math.random() * 900 + 100)}` },
  });
  const shop = await prisma.shop.create({
    data: {
      bakerId: baker.id, name: `桌号测试店${ctxId}`, city: '上海', contactPhone: '13800000000',
      status: 1, cover: '', tableCount,
      pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)),
      pickupEnd: new Date(Date.UTC(1970, 0, 1, 23, 59, 0)),
    },
  });
  const user = await prisma.user.create({
    data: {
      openid: `dine-customer-${ctxId}-${Date.now()}`, nickname: '堂食顾客', invitationCode: `DC${ctxId}${Math.floor(Math.random() * 900 + 100)}`,
      phoneEncrypted: aesEncrypt(`137${String(ctxId).padStart(4, '0')}0000`), phoneHash: hashPhone(`137${String(ctxId).padStart(4, '0')}0000`),
    },
  });
  const product = await prisma.product.create({
    data: { shopId: shop.id, name: `拿铁${ctxId}`, basePrice: 2500, stock: 99, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
  });
  return { shop, user, product };
}

const jwt = require('jsonwebtoken');
/** 顾客 token 必须同步写进 redis 会话（session:{uid}）：守卫会拿它比对，只签不写会 401。 */
async function userToken(user: any) {
  const t = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '2h' });
  await (app.get(RedisService) as any).set(`session:${user.id}`, t, 7200);
  return t;
}

describe('堂食桌号（扫码点单）生命线', () => {
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    Logger.overrideLogger(new SilentLogger());
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ApiResponseInterceptor());
    installRawBodyParser(app, expressJson);
    await app.init();
    prisma = app.get(PrismaService);
    await truncateAll(prisma);
    redisCli = (app.get(RedisService) as any).raw;
  }, 30000);

  beforeEach(async () => {
    const rlKeys = await redisCli.keys('rl:*');
    if (rlKeys.length) await redisCli.del(...rlKeys);
  });

  it('堂食带桌号 → 订单落库带上桌号（顾客扫 3 号桌码）', async () => {
    const { shop, user, product } = await makeContext(6);
    const r = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${await userToken(user)}`)
      .send({ shopId: shop.id, items: [{ productId: product.id, qty: 1 }], deliveryType: 1, serveType: 1, tableNo: 3 })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(r.body.code).toBe(200);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: r.body.data.orderId } });
    expect(order.serveType).toBe(1);
    expect(order.tableNo).toBe(3);
  });

  it('堂食桌号超出桌数 → 下单被拒，且不产生订单（防止二维码被贴到不存在的桌上）', async () => {
    const { shop, user, product } = await makeContext(6);
    const r = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${await userToken(user)}`)
      .send({ shopId: shop.id, items: [{ productId: product.id, qty: 1 }], deliveryType: 1, serveType: 1, tableNo: 99 });
    expect(r.body.code).not.toBe(200);
    expect(await prisma.order.count({ where: { shopId: shop.id } })).toBe(0);
  });

  it('打包单误传桌号 → 静默忽略、不报错、不落库（老版本客户端兼容）', async () => {
    const { shop, user, product } = await makeContext(6);
    const r = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${await userToken(user)}`)
      .send({ shopId: shop.id, items: [{ productId: product.id, qty: 1 }], deliveryType: 1, serveType: 2, tableNo: 5 })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(r.body.code).toBe(200);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: r.body.data.orderId } });
    expect(order.serveType).toBe(2);
    expect(order.tableNo).toBeNull();
  });

  it('店铺没启用桌数（tableCount=0）→ 带桌号下单被拒，不带桌号照常下单', async () => {
    const { shop, user, product } = await makeContext(0);
    const t = await userToken(user);
    const bad = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${t}`)
      .send({ shopId: shop.id, items: [{ productId: product.id, qty: 1 }], deliveryType: 1, serveType: 1, tableNo: 1 });
    expect(bad.body.code).not.toBe(200);

    const ok = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${t}`)
      .send({ shopId: shop.id, items: [{ productId: product.id, qty: 1 }], deliveryType: 1, serveType: 1 })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    expect(ok.body.code).toBe(200);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: ok.body.data.orderId } });
    expect(order.tableNo).toBeNull();
  });

  describe('桌码校验接口 GET /shops/:id/dine（扫码后先问一句"这桌存在吗"）', () => {
    it('有效桌号 → valid=true', async () => {
      const { shop } = await makeContext(6);
      const r = await request(app.getHttpServer()).get(`/api/v1/shops/${shop.id}/dine?table=3`).expect(200);
      expect(r.body.code).toBe(200);
      expect(r.body.data).toMatchObject({ valid: true, tableNo: 3, tableCount: 6 });
    });

    it('超出桌数 → valid=false 且给出人话提示，而不是 400 报错', async () => {
      const { shop } = await makeContext(6);
      const r = await request(app.getHttpServer()).get(`/api/v1/shops/${shop.id}/dine?table=7`).expect(200);
      expect(r.body.code).toBe(200);
      expect(r.body.data.valid).toBe(false);
      expect(r.body.data.message).toContain('6');
    });

    it('乱码/非数字 → valid=false（扫码拿到脏参数不能让页面崩）', async () => {
      const { shop } = await makeContext(6);
      const r = await request(app.getHttpServer()).get(`/api/v1/shops/${shop.id}/dine?table=abc`).expect(200);
      expect(r.body.data.valid).toBe(false);
    });

    it('店铺未启用桌数 → valid=false', async () => {
      const { shop } = await makeContext(0);
      const r = await request(app.getHttpServer()).get(`/api/v1/shops/${shop.id}/dine?table=1`).expect(200);
      expect(r.body.data.valid).toBe(false);
    });
  });

  it('后台订单列表把桌号带出来（店主看得到是哪桌的）', async () => {
    const { shop, user, product } = await makeContext(6);
    await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${await userToken(user)}`)
      .send({ shopId: shop.id, items: [{ productId: product.id, qty: 1 }], deliveryType: 1, serveType: 1, tableNo: 4 })
      .expect((res: any) => expect([200, 201]).toContain(res.status));

    // 管理员 token：直接签（与 login 写入 redis 的 session 校验无关的读接口，仍需 admin scope）
    const adminToken = jwt.sign({ uid: 1, openid: 'admin', role: 2, scope: 'admin' }, process.env.JWT_SECRET, { expiresIn: '2h' });
    await redisCli.set('session:admin:1', adminToken, 'EX', 3600);
    const r = await request(app.getHttpServer())
      .get(`/api/v1/admin/orders?page=1&pageSize=50`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const hit = (r.body.data.list || []).find((o: any) => o.shopId === shop.id);
    expect(hit).toBeTruthy();
    expect(hit.tableNo).toBe(4);
    expect(hit._serveText).toContain('4 号桌');
  });

  // ---- 收银台代客开单（店主在店里手开单）----
  // 这条链路之前漏了：DTO 白名单把 tableNo 静默剥掉，店主写进备注的「3号桌」订单列表看不见。
  describe('收银台代客开单带桌号', () => {
    async function adminToken() {
      const t = jwt.sign({ uid: 1, openid: 'admin', role: 2, scope: 'admin' }, process.env.JWT_SECRET, { expiresIn: '2h' });
      await redisCli.set('session:admin:1', t, 'EX', 3600);
      return t;
    }

    it('收银台堂食选 3 号桌 → 落库且后台能看到（不再靠备注）', async () => {
      const { shop, product } = await makeContext(6);
      const r = await request(app.getHttpServer())
        .post('/api/v1/admin/orders/cash')
        .set('Authorization', `Bearer ${await adminToken()}`)
        .send({ items: [{ productId: product.id, qty: 1 }], deliveryType: 1, serveType: 1, tableNo: 3 })
        .expect((res: any) => expect([200, 201]).toContain(res.status));
      const orderId = r.body.data.orderId;
      const order = await prisma.order.findUnique({ where: { id: orderId } });
      expect(order!.serveType).toBe(1);
      expect(order!.tableNo).toBe(3);
      void shop;
    });

    it('收银台不选桌 → 正常建单，桌号为空（不阻断收银）', async () => {
      const { product } = await makeContext(6);
      const r = await request(app.getHttpServer())
        .post('/api/v1/admin/orders/cash')
        .set('Authorization', `Bearer ${await adminToken()}`)
        .send({ items: [{ productId: product.id, qty: 1 }], deliveryType: 1, serveType: 1 })
        .expect((res: any) => expect([200, 201]).toContain(res.status));
      const order = await prisma.order.findUnique({ where: { id: r.body.data.orderId } });
      expect(order!.tableNo).toBeNull();
    });

    it('收银台打包单传了桌号 → 静默忽略（不能把打包单卡死）', async () => {
      const { product } = await makeContext(6);
      const r = await request(app.getHttpServer())
        .post('/api/v1/admin/orders/cash')
        .set('Authorization', `Bearer ${await adminToken()}`)
        .send({ items: [{ productId: product.id, qty: 1 }], deliveryType: 1, serveType: 2, tableNo: 5 })
        .expect((res: any) => expect([200, 201]).toContain(res.status));
      const order = await prisma.order.findUnique({ where: { id: r.body.data.orderId } });
      expect(order!.tableNo).toBeNull();
    });

    it('收银台选了不存在的桌号 → 拒绝建单（不能产生店主找不到的桌单）', async () => {
      const { shop, product } = await makeContext(2);
      const before = await prisma.order.count({ where: { shopId: shop.id } });
      await request(app.getHttpServer())
        .post('/api/v1/admin/orders/cash')
        .set('Authorization', `Bearer ${await adminToken()}`)
        .send({ items: [{ productId: product.id, qty: 1 }], deliveryType: 1, serveType: 1, tableNo: 9 })
        .expect((res: any) => expect(res.status).toBeGreaterThanOrEqual(400));
      const after = await prisma.order.count({ where: { shopId: shop.id } });
      expect(after).toBe(before);
    });
  });
});