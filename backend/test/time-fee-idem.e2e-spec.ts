/**
 * 批次七补充 e2e：运费边界（T5）+ 同 trade_no 并发双回调幂等（T1 变体）。
 * 前置与 money-lifeline.e2e-spec.ts 相同（独立测试库 + 测试 Redis + seed）。
 */
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
// eslint-disable-next-line
const request: any = require('supertest');
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ApiResponseInterceptor } from '../src/common/interceptors/api-response.interceptor';
import { SilentLogger } from './test.logger';
import { PaymentService } from '../src/modules/payment/payment.service';
import { RedisService } from '../src/common/redis/redis.service';
// eslint-disable-next-line
import { aesEncrypt, hashPhone } from '../src/common/utils/crypto';
// eslint-disable-next-line
const jwt = require('jsonwebtoken');
// eslint-disable-next-line
const crypto = require('crypto');

let app: INestApplication;
let prisma: PrismaService;
let token = '';
let ctxId = 0;

function ymdOffset(days: number): string {
  const d = new Date(Date.now() + days * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function wxCallback(orderNo: string, totalFee: number, mchId: string, key: string, extra: any = {}) {
  const p: any = {
    return_code: 'SUCCESS',
    mch_id: mchId,
    result_code: 'SUCCESS',
    out_trade_no: orderNo,
    total_fee: String(totalFee),
    ...extra,
  };
  const signStr = Object.keys(p).sort().filter((k) => k !== 'sign' && p[k]).map((k) => `${k}=${p[k]}`).join('&') + `&key=${key}`;
  p.sign = crypto.createHash('md5').update(signStr, 'utf8').digest('hex').toUpperCase();
  return p;
}

// 与后端 haversine 同公式（本文件只用于自检偏移点是否落在目标距离段）
function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** 从店铺坐标出发，往东偏 kmKm 得到目标坐标（同纬度近似：每度经度 ≈ 111.32·cos(纬度) km） */
function offsetEast(lat: number, lon: number, km: number): { latitude: number; longitude: number } {
  const dLon = km / (111.32 * Math.cos((lat * Math.PI) / 180));
  return { latitude: lat, longitude: lon + dLon };
}

function shortCode(prefix: string): string {
  return `${prefix}${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 1e5)}`.slice(0, 16);
}

// 与 money-lifeline 相同的隔离上下文（复制最小实现，避免跨文件耦合）
async function makeIsolatedContext(): Promise<{ shop: any; user: any }> {
  ctxId += 1;
  const baker = await prisma.user.create({
    data: { openid: `baker-${ctxId}-${Date.now()}-${Math.floor(Math.random() * 1000)}`, role: 1, invitationCode: shortCode('BK') },
  });
  const shop = await prisma.shop.create({
    data: {
      bakerId: baker.id, name: `测试店${ctxId}`, city: '上海',
      contactPhone: '13800000000', status: 1, cover: '',
      // 营业 00:00-23:59：避免跑测时间漂移
      pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)),
      pickupEnd: new Date(Date.UTC(1970, 0, 1, 23, 59, 0)),
    },
  });
  const phone = `139${String(ctxId).padStart(4, '0')}0000`;
  const user = await prisma.user.create({
    data: { openid: `customer-${ctxId}-${Date.now()}-${Math.floor(Math.random() * 1000)}`, nickname: '测试顾客', invitationCode: shortCode('CU'), phoneEncrypted: aesEncrypt(phone), phoneHash: hashPhone(phone) },
  });
  return { shop, user };
}

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  moduleRef.useLogger(new SilentLogger() as any);
  app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new ApiResponseInterceptor());
  await app.init();
  prisma = app.get(PrismaService);
  ctxId += 1;

  const loginRes = await request(app.getHttpServer())
    .post('/api/v1/admin/auth/login')
    .send({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_TEST_PASSWORD || 'admin' });
  if (loginRes.body?.code !== 200 || !loginRes.body?.data?.token) {
    throw new Error('admin 登录失败');
  }
  token = loginRes.body.data.token;
  await (app.get(RedisService) as any).set(`session:admin`, token, 3600);
});

afterAll(async () => {
  if (app) await app.close();
});

describe('运费边界 + 回调幂等', () => {
  it('T5: 配送费边界 ≤1km / 1–3km / ≥3km / 超范围', async () => {
    const { shop, user } = await makeIsolatedContext();
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);

    // 店铺位于 (30, 120)，配送半径 5km，三档运费
    await prisma.shop.update({
      where: { id: shop.id },
      data: {
        longitude: '120.0000000', latitude: '30.0000000',
        deliveryRadiusKm: 5, deliveryFeeWithin1: 400, deliveryFee1to3: 700, deliveryFeeFrom3: 1000, minDeliveryAmount: 0,
      } as any,
    });
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `配送品${ctxId}`, basePrice: 5000, stock: null, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });

    const mkAddr = async (km: number) => {
      const pt = offsetEast(30.0, 120.0, km);
      return prisma.address.create({
        data: {
          userId: user.id, receiver: '张三', phoneEncrypted: aesEncrypt('13800001111'),
          province: '浙', city: 'H', district: 'D', detail: `x${km}km`,
          longitude: String(pt.longitude), latitude: String(pt.latitude),
        } as any,
      });
    };

    const previewAt = async (km: number) => {
      const addr = await mkAddr(km);
      return request(app.getHttpServer())
        .post('/api/v1/orders/preview')
        .set('Authorization', `Bearer ${userToken}`)
        .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 2, serveType: 3, addressId: addr.id, pickupDate: ymdOffset(0) });
    };

    // 距离核对（自检偏移点是否落在目标段）
    expect(haversine(30.0, 120.0, 30.0, offsetEast(30.0, 120.0, 0.5).longitude)).toBeLessThan(1);
    const d2 = haversine(30.0, 120.0, 30.0, offsetEast(30.0, 120.0, 2).longitude);
    expect(d2).toBeGreaterThan(1); expect(d2).toBeLessThan(3);
    expect(haversine(30.0, 120.0, 30.0, offsetEast(30.0, 120.0, 3.5).longitude)).toBeGreaterThanOrEqual(3);

    const r05 = await previewAt(0.5); expect([200, 201]).toContain(r05.status); expect(r05.body.data.freightAmount).toBe(400);
    const r2 = await previewAt(2); expect([200, 201]).toContain(r2.status); expect(r2.body.data.freightAmount).toBe(700);
    const r3 = await previewAt(3.5); expect([200, 201]).toContain(r3.status); expect(r3.body.data.freightAmount).toBe(1000);
    const r6 = await previewAt(6); // 超出 5km 半径
    expect([400, 403, 422]).toContain(r6.status);
  });

  it('T1v: 同 trade_no 并发双回调（Promise.all）→ 只入账一次、流水 1 条', async () => {
    const { shop, user } = await makeIsolatedContext();
    const userToken = jwt.sign({ uid: user.id, openid: user.openid, role: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await (app.get(RedisService) as any).set(`session:${user.id}`, userToken, 3600);
    const p = await prisma.product.create({
      data: { shopId: shop.id, name: `并发咖${ctxId}`, basePrice: 3000, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const created = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ shopId: shop.id, items: [{ productId: p.id, qty: 1 }], deliveryType: 1, pickupDate: ymdOffset(0) })
      .expect((r) => expect([200, 201]).toContain(r.status));
    const oid = created.body.data.orderId;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: oid } });

    const payment = app.get(PaymentService);
    const cb = wxCallback(order.orderNo, order.finalAmount, process.env.WX_MCH_ID || '0000000000', process.env.WX_PAY_KEY || '000000000000000000000000000000', { transaction_id: `TXCONC${ctxId}` });
    const [a, b] = await Promise.all([
      payment.handleWxCallback(cb),
      payment.handleWxCallback(cb),
    ]);
    expect(a).toContain('SUCCESS');
    expect(b).toContain('SUCCESS'); // 重放应答成功但不再入账
    expect((await prisma.order.findUniqueOrThrow({ where: { id: oid } })).status).toBe(2);
    expect(await prisma.paymentTransaction.count({ where: { orderId: oid } })).toBe(1);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(4); // 只扣一次
  });
});
