/**
 * e2e：幂等中间件（Idempotency-Key）。
 *
 * 存在理由：这个中间件此前**从未被任何测试覆盖**（`grep -rn 'Idempotency-Key' test/` 为空），
 * 于是「只在 HTTP 200 时缓存」这个致命条件一直没人发现 —— Nest 对 `@Post()` 的默认状态码是
 * 201 Created，全项目 56 个 POST 路由没有一个改成 200，结果是响应永远不入缓存、
 * 「重复提交只执行一次」对全部 POST 实际失效（实测同 key 连发两次会建两张单）。
 * 下面的用例就是拦住它的那道闸：只要有人把状态码判断改回去，这里立刻变红。
 */
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';

const request: any = require('supertest');
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ApiResponseInterceptor } from '../src/common/interceptors/api-response.interceptor';
import { SilentLogger } from './test.logger';
import { RedisService } from '../src/common/redis/redis.service';
import { truncateAll } from './db-clean';
import { aesEncrypt, hashPhone } from '../src/common/utils/crypto';

const jwt = require('jsonwebtoken');
const { beijingDatePlusDays } = require('../src/common/utils/beijing-time');

let app: INestApplication;
let prisma: PrismaService;
let ctxId = 0;

function ymdOffset(days: number): string {
  const { year, month, day } = beijingDatePlusDays(days);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

async function seedMain(db: PrismaService) {
  await db.user.upsert({
    where: { openid: 'admin-root' },
    update: { role: 2 },
    create: { openid: 'admin-root', role: 2, invitationCode: 'ADMINROOT1' },
  });
}

/** 最小可下单上下文：店主 + 门店 + 分类 + 商品 + 已绑号会员（带 token） */
async function makeCtx() {
  ctxId += 1;
  const baker = await prisma.user.create({
    data: { openid: `idem-bk-${ctxId}`, role: 1, invitationCode: `IB${ctxId}0000` },
  });
  const shop = await prisma.shop.create({
    data: {
      bakerId: baker.id,
      name: `幂等店${ctxId}`,
      city: '上海',
      contactPhone: '138',
      status: 1,
      cover: '',
      pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)),
      pickupEnd: new Date(Date.UTC(1970, 0, 1, 23, 59, 0)),
    },
  });
  const cat = await prisma.category.create({ data: { shopId: shop.id, name: `饮品${ctxId}`, sortOrder: 1 } });
  const coffee = await prisma.product.create({
    data: {
      shopId: shop.id,
      categoryId: cat.id,
      name: `咖啡${ctxId}`,
      basePrice: 2000,
      stock: 50,
      isActive: 1,
      specType: 1,
      mainImages: [],
    },
  });
  const phone = `138${String(ctxId).padStart(4, '0')}0000`;
  const user = await prisma.user.create({
    data: {
      openid: `idem-cu-${ctxId}`,
      nickname: '幂等顾客',
      invitationCode: `IC${ctxId}0000`,
      phoneEncrypted: aesEncrypt(phone),
      phoneHash: hashPhone(phone),
    },
  });
  const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '2h' });
  await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 7200);
  return { shop, coffee, user, userToken };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('幂等中间件：带 Idempotency-Key 的重复提交只执行一次', () => {
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    Logger.overrideLogger(new SilentLogger());
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ApiResponseInterceptor());
    await app.init();
    prisma = app.get(PrismaService);
    await truncateAll(prisma);
    await seedMain(prisma);
  });

  afterAll(async () => {
    await app.close();
  });

  it('同一个 key 同内容重发 → 回放第一次的响应；同 key 换内容 → 当新请求执行（不回放旧单）', async () => {
    const { shop, coffee, user, userToken } = await makeCtx();
    const key = `idem-a-${ctxId}`;
    const mk = (qty: number) => ({
      shopId: shop.id,
      deliveryType: 1,
      serveType: 2,
      items: [{ productId: coffee.id, qty, pickupDate: ymdOffset(0) }],
    });

    const first = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .set('Idempotency-Key', key)
      .send(mk(1));
    // 注意这里断言的是 201：POST 的默认状态码。中间件必须认 2xx，只认 200 就会漏掉全部 POST。
    expect(first.status).toBe(201);
    expect(first.body.code).toBe(200);
    expect(first.body.data.finalAmount).toBe(2000);

    // 等缓存的 SET 落地（它是异步不 await 的），再同内容重发 → 回放，不建第二单
    await sleep(200);
    const replay = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .set('Idempotency-Key', key)
      .send(mk(1));
    expect(replay.body.data.orderId).toBe(first.body.data.orderId);
    expect(await prisma.order.count({ where: { userId: user.id } })).toBe(1);

    // 同一把 key 换内容（2 杯）：缓存键含请求体摘要，当新请求执行、建第二单——
    // 防止「响应丢失后改了金额/数量重提，被回放旧单却按新金额提示」的账实不符
    const second = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .set('Idempotency-Key', key)
      .send(mk(2));
    expect(second.status).toBe(201);
    expect(second.body.data.orderId).not.toBe(first.body.data.orderId);
    expect(second.body.data.finalAmount).toBe(4000);
    expect(await prisma.order.count({ where: { userId: user.id } })).toBe(2);
  });

  it('对照组：换一个 key 就是两笔不同请求（别把幂等做成"一人只能下一单"）', async () => {
    const { shop, coffee, user, userToken } = await makeCtx();
    const payload = {
      shopId: shop.id,
      deliveryType: 1,
      serveType: 2,
      items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }],
    };
    const a = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .set('Idempotency-Key', `idem-b1-${ctxId}`)
      .send(payload);
    const b = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .set('Idempotency-Key', `idem-b2-${ctxId}`)
      .send(payload);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.body.data.orderId).not.toBe(b.body.data.orderId);
    expect(await prisma.order.count({ where: { userId: user.id } })).toBe(2);
  });

  it('不带 key 时行为不变（该头是可选能力）', async () => {
    const { shop, coffee, user, userToken } = await makeCtx();
    const payload = {
      shopId: shop.id,
      deliveryType: 1,
      serveType: 2,
      items: [{ productId: coffee.id, qty: 1, pickupDate: ymdOffset(0) }],
    };
    const r = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send(payload);
    expect(r.status).toBe(201);
    expect(await prisma.order.count({ where: { userId: user.id } })).toBe(1);
  });
});
