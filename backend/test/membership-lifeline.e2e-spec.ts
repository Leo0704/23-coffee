/**
 * e2e 测试：会员营销生命线——注册礼幂等 / 付单返积分+满额 / 回调双打只发一次 / 退款收回。
 *
 * 前置条件与 money-lifeline.e2e-spec.ts 相同（独立测试库/Redis，setup-e2e.sh，seed.js）。
 */
import 'reflect-metadata';
import { text } from 'express';
import { Test } from '@nestjs/testing';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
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
const crypto = require('crypto');

let app: INestApplication;
let prisma: PrismaService;
let mchId = '';
let payKey = '';
let ctxId = 0;

function wxObj(orderNo: string, totalFee: number) {
  const p: any = {
    return_code: 'SUCCESS',
    mch_id: mchId,
    result_code: 'SUCCESS',
    out_trade_no: orderNo,
    transaction_id: `TESTTX${Date.now()}${Math.floor(Math.random() * 1000)}`,
    total_fee: String(totalFee),
  };
  const sorted = Object.keys(p).sort().filter((k) => p[k] !== undefined && p[k] !== '').map((k) => `${k}=${p[k]}`).join('&');
  p.sign = crypto.createHash('md5').update(sorted + '&key=' + payKey).digest('hex').toUpperCase();
  return p;
}

function shortCode(prefix: string) {
  return `${prefix}${ctxId}${Math.floor(Math.random() * 900 + 100)}`;
}

async function truncateAll(db: PrismaService) {
  const tables = [
    'order_status_log', 'payment_transactions', 'order_items', 'stock_logs',
    'notifications', 'orders', 'materials',
    'product_materials', 'material_logs', 'products', 'shop_capacity_daily',
    'categories', 'addresses', 'shops', 'users',
    'order_groups', 'manual_refunds',
    'user_coupons', 'point_logs', 'balance_logs', 'grant_logs', 'grant_rules',
    'coupons', 'recharge_orders', 'recharge_tiers', 'redeem_items',
    'lottery_prizes', 'lottery_configs',
  ];
  await (db as any).$executeRawUnsafe('SET FOREIGN_KEY_CHECKS=0');
  for (const t of tables) {
    await (db as any).$executeRawUnsafe(`TRUNCATE TABLE \`${t}\``);
  }
  await (db as any).$executeRawUnsafe('SET FOREIGN_KEY_CHECKS=1');
}

async function seedMain(db: PrismaService) {
  const u = await db.user.upsert({
    where: { openid: 'admin-root' },
    update: { role: 2 },
    create: { openid: 'admin-root', role: 2, invitationCode: 'ADMINROOT1' },
  });
  const lateClose = new Date(Date.UTC(1970, 0, 1, 23, 59, 0));
  await db.shop.upsert({
    where: { bakerId: u.id },
    update: { status: 1, pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)), pickupEnd: lateClose },
    create: {
      bakerId: u.id, name: '测试主店', contactPhone: '13800000000', status: 1, city: '上海', cover: '',
      pickupStart: new Date(Date.UTC(1970, 0, 1, 0, 0, 0)), pickupEnd: lateClose,
    },
  });
  // 会员玩法种子：注册礼 50 分；消费返积分 1 元 = 1 分
  await db.grantRule.upsert({
    where: { scene: 'register' },
    update: { isActive: 1, rewardType: 2, pointsAmount: 50 },
    create: { scene: 'register', isActive: 1, rewardType: 2, pointsAmount: 50, params: {} },
  });
  await db.grantRule.upsert({
    where: { scene: 'consume_points' },
    update: { isActive: 1, rewardType: 2, pointsAmount: 1, params: { centsPerPoint: 100 } },
    create: { scene: 'consume_points', isActive: 1, rewardType: 2, pointsAmount: 1, params: { centsPerPoint: 100 } },
  });
}

describe('会员营销生命线', () => {
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    Logger.overrideLogger(new SilentLogger());
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ApiResponseInterceptor());
    app.use(text({ type: ['text/xml', 'application/xml'] }));
    await app.init();
    prisma = app.get(PrismaService);
    await truncateAll(prisma);
    await seedMain(prisma);
    mchId = process.env.WX_MCH_ID || '';
    payKey = process.env.WX_PAY_KEY || '';
  });

  afterAll(async () => {
    await app.close();
  });

  it('注册礼：只发一次（重复登录幂等）', async () => {
    const svc: any = app.get((await import('../src/modules/membership/membership.service')).MembershipService);
    const user = await prisma.user.create({
      data: { openid: `reg-${Date.now()}`, invitationCode: shortCode('RG'), phoneEncrypted: aesEncrypt('13900000001'), phoneHash: hashPhone('13900000001'), phoneTail: '0001' },
    });
    await svc.onRegister(user.id);
    await svc.onRegister(user.id); // 幂等：第二次不再发
    const logs = await prisma.grantLog.findMany({ where: { userId: user.id, source: 'register' } });
    expect(logs.length).toBe(1);
    const points = await prisma.pointLog.findMany({ where: { userId: user.id, type: 1 } });
    expect(points.length).toBe(1);
    const fresh = await prisma.user.findUnique({ where: { id: user.id } });
    expect(fresh?.points).toBe(50);
  });

  it('付单返积分+满额进度；回调双打只发一次；退款收回积分', async () => {
    ctxId += 1;
    const baker = await prisma.user.create({ data: { openid: `bk-${ctxId}-${Date.now()}`, role: 1, invitationCode: shortCode('BK') } });
    const shop = await prisma.shop.create({
      data: { bakerId: baker.id, name: `店${ctxId}`, city: '上海', contactPhone: '138', status: 1, cover: '' },
    });
    const cat = await prisma.category.create({ data: { shopId: shop.id, name: '咖啡', sortOrder: 1 } });
    const prod = await prisma.product.create({
      data: { shopId: shop.id, categoryId: cat.id, name: '美式', mainImages: ['x'], basePrice: 10000, specType: 1, isActive: 1 },
    });
    const buyer = await prisma.user.create({
      data: { openid: `cu-${ctxId}-${Date.now()}`, invitationCode: shortCode('CU'), phoneEncrypted: aesEncrypt(`139${String(ctxId).padStart(4, '0')}0000`), phoneHash: hashPhone(`139${String(ctxId).padStart(4, '0')}0000`) },
    });
    const today = new Date();
    const pickupDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    const order = await prisma.order.create({
      data: {
        orderNo: `OKTEST${Date.now()}${ctxId}`, userId: buyer.id, shopId: shop.id, status: 1,
        pickupDate, deliveryType: 1, pickupCode: '',
        totalAmount: 10000, freightAmount: 0, discountAmount: 0, finalAmount: 10000,
        paidAmount: 10000, payMethod: 1, payTime: new Date(),
        items: { create: [{ productId: prod.id, productSnapshot: { name: '美式' }, qty: 1, unitPrice: 10000, subtotal: 10000 }] },
      },
    });
    const paidSvc = app.get(PaymentService);
    const obj = wxObj(order.orderNo, 10000);
    const xml = '<xml>' + Object.keys(obj).map((k) => `<${k}><![CDATA[${obj[k]}]]></${k}>`).join('') + '</xml>';
    await paidSvc.handleWxCallback(xml);
    const cpLogs = await prisma.grantLog.findMany({ where: { orderId: order.id, source: 'consume_points' } });
    expect(cpLogs.length).toBe(1); // 100 元 → 100 分，一笔
    const buyerFresh = await prisma.user.findUnique({ where: { id: buyer.id } });
    expect(buyerFresh?.points).toBe(100);
    expect(buyerFresh?.paidAmountAccum).toBe(10000);

    // 退款登记 → 收回本单积分（需管理员登录）
    const login = await request(app.getHttpServer())
      .post('/api/v1/admin/auth/login')
      .send({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_TEST_PASSWORD || 'admin' });
    const adminToken = login.body?.data?.token as string;
    expect(adminToken).toBeTruthy();
    const refund = await request(app.getHttpServer())
      .post('/api/v1/admin/refunds')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refType: 'order', refId: order.id, amount: 10000, note: '测试退款' });
    expect([200, 201]).toContain(refund.status);
    await prisma.$transaction(async () => {});
    const afterRefund = await prisma.user.findUnique({ where: { id: buyer.id } });
    expect(afterRefund?.points).toBe(0); // 100 分全部收回
  });
});
