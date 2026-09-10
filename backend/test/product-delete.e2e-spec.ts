/**
 * e2e 测试：商品删除（后台「商品管理 → 删除」）。
 *
 * 守两条线：
 *  1) 从未被下过单的商品 → 真删除，且配方/库存流水/积分兑换项一并清掉（不留悬空行）
 *  2) 有历史订单的商品 → 必须拒绝（order_items.product_id 是硬外键，删了订单记录会断），商品仍在
 * 顺带守住「分类删不掉」那个死锁的前提：商品删干净后，挂过商品的分类就能删了。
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

let app: INestApplication;
let prisma: PrismaService;
let token = '';
let ctxId = 0;

async function makeIsolatedShop() {
  ctxId += 1;
  const baker = await prisma.user.create({
    data: { openid: `del-baker-${ctxId}-${Date.now()}`, role: 1, invitationCode: `DB${ctxId}${Math.floor(Math.random() * 900 + 100)}` },
  });
  const shop = await prisma.shop.create({
    data: { bakerId: baker.id, name: `删除测试店${ctxId}`, city: '上海', contactPhone: '13800000000', status: 1, cover: '' },
  });
  return shop;
}

describe('商品删除：无订单可删、有订单拒绝', () => {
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

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/admin/auth/login')
      .send({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_TEST_PASSWORD || 'admin' })
      .expect((res: any) => expect([200, 201]).toContain(res.status));
    if (loginRes.body?.code !== 200 || !loginRes.body?.data?.token) {
      throw new Error('admin 登录失败（ADMIN_PASS_HASH 与 ADMIN_TEST_PASSWORD 需对应）');
    }
    token = loginRes.body.data.token;
  }, 30000);

  afterAll(async () => { await app?.close(); });

  it('从未下过单的商品：删除成功，配方/库存流水/积分兑换项一并清掉', async () => {
    const shop = await makeIsolatedShop();
    const product = await prisma.product.create({
      data: { shopId: shop.id, name: `待删商品${ctxId}`, basePrice: 1800, stock: 10, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    // 造出三类关联，验证它们跟着商品一起消失（否则会变成指向已删商品的悬空行）
    const material = await prisma.material.create({
      data: { name: `测试耗材${ctxId}`, unit: 'g', stock: 100, alertThreshold: 0, isActive: 1 },
    });
    await prisma.productMaterial.create({ data: { productId: product.id, materialId: material.id, qtyPerUnit: 1, scene: 0 } });
    await prisma.stockLog.create({ data: { productId: product.id, changeAmount: 10, afterAmount: 10, reason: 'manual' } });
    await prisma.redeemItem.create({ data: { shopId: shop.id, productId: product.id, pointsCost: 100, isActive: 1 } });

    const res = await request(app.getHttpServer())
      .delete(`/api/v1/admin/products/${product.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.body.code).toBe(200);

    expect(await prisma.product.findUnique({ where: { id: product.id } })).toBeNull();
    expect(await prisma.productMaterial.count({ where: { productId: product.id } })).toBe(0);
    expect(await prisma.stockLog.count({ where: { productId: product.id } })).toBe(0);
    expect(await prisma.redeemItem.count({ where: { productId: product.id } })).toBe(0);
    // 耗材本身不该被误删（只删配方挂钩，不删耗材）
    expect(await prisma.material.findUnique({ where: { id: material.id } })).not.toBeNull();
  }, 30000);

  it('有历史订单的商品：拒绝删除，商品仍在', async () => {
    const shop = await makeIsolatedShop();
    const product = await prisma.product.create({
      data: { shopId: shop.id, name: `有订单商品${ctxId}`, basePrice: 2000, stock: 5, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });
    const customer = await prisma.user.create({
      data: { openid: `del-cust-${ctxId}-${Date.now()}`, nickname: '测试顾客', invitationCode: `DC${ctxId}${Math.floor(Math.random() * 900 + 100)}` },
    });
    const order = await prisma.order.create({
      data: {
        orderNo: `DELTEST${ctxId}${Date.now()}`, userId: customer.id, shopId: shop.id, status: 8,
        pickupDate: new Date(), deliveryType: 1, serveType: 2, pickupCode: 'X1',
        totalAmount: 2000, finalAmount: 2000, paidAmount: 2000, payMethod: 1,
      },
    });
    await prisma.orderItem.create({
      data: { orderId: order.id, productId: product.id, productSnapshot: { name: product.name }, qty: 1, unitPrice: 2000, subtotal: 2000 },
    });

    const res = await request(app.getHttpServer())
      .delete(`/api/v1/admin/products/${product.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.body.code).not.toBe(200); // 拒绝
    expect(String(res.body.message)).toContain('下架'); // 文案要指条明路，不能只说“不能删”
    expect(await prisma.product.findUnique({ where: { id: product.id } })).not.toBeNull();
    expect(await prisma.orderItem.count({ where: { productId: product.id } })).toBe(1);
  }, 30000);

  it('商品不存在：报错而不是静默成功', async () => {
    const res = await request(app.getHttpServer())
      .delete('/api/v1/admin/products/99999999')
      .set('Authorization', `Bearer ${token}`);
    expect(res.body.code).not.toBe(200);
  }, 30000);

  it('删干净商品后，挂过商品的分类可以删了（原先的死锁解开）', async () => {
    const shop = await makeIsolatedShop();
    const parent = await prisma.category.create({ data: { shopId: shop.id, name: `父类${ctxId}`, sortOrder: 1, isActive: 1 } });
    const child = await prisma.category.create({ data: { shopId: shop.id, name: `子类${ctxId}`, parentId: parent.id, sortOrder: 1, isActive: 1 } });
    const product = await prisma.product.create({
      data: { shopId: shop.id, name: `占位商品${ctxId}`, categoryId: child.id, basePrice: 1000, stock: 1, isActive: 1, specType: 1, mainImages: [], sortOrder: 1 },
    });

    // 第一步：有商品时，分类必须删不掉（后端原来就有的约束，先确认它还在）
    const blocked = await request(app.getHttpServer())
      .delete(`/api/v1/categories/${child.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(blocked.body.code).not.toBe(200);

    // 第二步：删掉商品——这就是原先缺的那一步，导致“先删商品再删分类”根本走不通
    const del = await request(app.getHttpServer())
      .delete(`/api/v1/admin/products/${product.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(del.body.code).toBe(200);

    // 第三步：现在分类能删了
    const ok = await request(app.getHttpServer())
      .delete(`/api/v1/categories/${child.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(ok.body.code).toBe(200);
    expect(await prisma.category.findUnique({ where: { id: child.id } })).toBeNull();
  }, 30000);
});
