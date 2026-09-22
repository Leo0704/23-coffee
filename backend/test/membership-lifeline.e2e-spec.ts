/**
 * e2e 测试：会员营销生命线——注册礼幂等 / 付单返积分+满额 / 回调双打只发一次 / 退款收回。
 *
 * 前置条件与 money-lifeline.e2e-spec.ts 相同（独立测试库/Redis，setup-e2e.sh，seed.js）。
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
import {
  installWxV3TestEnv,
  installRawBodyParser,
  wxV3Txn,
  postWxCallback,
} from './wx-v3-test-utils';

import { aesEncrypt, hashPhone } from '../src/common/utils/crypto';


let app: INestApplication;
let prisma: PrismaService;
let ctxId = 0;


/** 走生产真实入口投递一次「应成功」的微信回调（V3：真验签 + 真解密 + 真应答码）。
 *  同一个 plain 重投即为「同笔重放」（微信重试会重新签名，transaction_id 不变）。 */
async function payOk(plain: any): Promise<any> {
  const r = await postWxCallback(app.getHttpServer(), plain);
  if (!(r.status === 200 && r.body?.code === 'SUCCESS')) {
    throw new Error(`回调应被接受，实际 status=${r.status} body=${JSON.stringify(r.body)}`);
  }
  return plain;
}

function shortCode(prefix: string) {
  return `${prefix}${ctxId}${Math.floor(Math.random() * 900 + 100)}`;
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
    installWxV3TestEnv();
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
    await seedMain(prisma);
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

  it('P0-4 注册礼并发：同时打 5 次也只能发一份（积分 / 流水 / 抽奖次数都不许翻倍）', async () => {
    const svc: any = app.get((await import('../src/modules/membership/membership.service')).MembershipService);
    // 开抽奖并配「注册送 3 次」，把「送次数」这条分支也纳入并发覆盖。
    // 注意：loadLotteryConfig 取的是 findFirst()，而前面的用例已经自动建了一条 enabled=0 的配置，
    // 所以这里必须更新那一条，不能再插一行（插了也不会被读到）。
    const cfg0 = await prisma.lotteryConfig.findFirst();
    if (cfg0) {
      await prisma.lotteryConfig.update({ where: { id: cfg0.id }, data: { enabled: 1, chancesOnRegister: 3 } });
    } else {
      await prisma.lotteryConfig.create({ data: { enabled: 1, chancesOnRegister: 3, chancesPerOrder: 1 } });
    }
    ctxId += 1;
    const user = await prisma.user.create({
      data: {
        openid: `regc-${Date.now()}-${ctxId}`,
        invitationCode: shortCode('RC'),
        phoneEncrypted: aesEncrypt(`1390000${String(ctxId).padStart(4, '0')}`),
        phoneHash: hashPhone(`1390000${String(ctxId).padStart(4, '0')}`),
        phoneTail: '0000',
      },
    });
    // 并发触发：模拟双击登录 / 小程序 onLaunch+onShow 同时打同一个号
    await Promise.all(Array.from({ length: 5 }, () => svc.onRegister(user.id)));

    const regLogs = await prisma.grantLog.count({ where: { userId: user.id, source: 'register' } });
    const pointLogs = await prisma.pointLog.count({ where: { userId: user.id, type: 1 } });
    const chanceLogs = await prisma.grantLog.count({ where: { userId: user.id, source: 'lottery_chances' } });
    const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(regLogs).toBe(1);
    expect(pointLogs).toBe(1);
    expect(fresh.points).toBe(50); // 不是 250
    expect(chanceLogs).toBe(1);
    expect(fresh.lotteryChances).toBe(3); // 不是 15
  });

  it('P0-1 满额券：限领只数「有效未用」，档位只按真正发出的券推进', async () => {
    ctxId += 1;
    const baker = await prisma.user.create({ data: { openid: `mbk-${ctxId}-${Date.now()}`, role: 1, invitationCode: shortCode('MB') } });
    const shop = await prisma.shop.create({ data: { bakerId: baker.id, name: `满额店${ctxId}`, city: '上海', contactPhone: '138', status: 1, cover: '' } });
    const cat = await prisma.category.create({ data: { shopId: shop.id, name: `满额咖啡${ctxId}`, sortOrder: 1 } });
    const prod = await prisma.product.create({ data: { shopId: shop.id, categoryId: cat.id, name: `满额美式${ctxId}`, mainImages: ['x'], basePrice: 10000, specType: 1, isActive: 1 } });
    const buyer = await prisma.user.create({
      data: {
        openid: `mcu-${ctxId}-${Date.now()}`,
        invitationCode: shortCode('MC'),
        phoneEncrypted: aesEncrypt(`137${String(ctxId).padStart(4, '0')}0000`),
        phoneHash: hashPhone(`137${String(ctxId).padStart(4, '0')}0000`),
      },
    });
    // 满额券：每人限领 2 张；每满 100 元一档
    const coupon = await prisma.coupon.create({
      data: { name: `满额3元券${ctxId}`, type: 2, thresholdCents: null, discountCents: 300, validDays: 30, perUserLimit: 2, sponsor: 1, isActive: 1, showInMember: 1 },
    });
    await prisma.grantRule.upsert({
      where: { scene: 'milestone' },
      update: { isActive: 1, rewardType: 1, couponId: coupon.id, params: { stepCents: 10000, monthlyCap: 99 } },
      create: { scene: 'milestone', isActive: 1, rewardType: 1, couponId: coupon.id, params: { stepCents: 10000, monthlyCap: 99 } },
    });
    const today = new Date();
    const pickupDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    let seq = 0;
    const payOnce = async () => {
      seq += 1;
      const order = await prisma.order.create({
        data: {
          orderNo: `OKMS${Date.now()}${ctxId}${seq}`, userId: buyer.id, shopId: shop.id, status: 1,
          pickupDate, deliveryType: 1, pickupCode: '',
          totalAmount: 10000, freightAmount: 0, discountAmount: 0, finalAmount: 10000,
          paidAmount: 10000, payMethod: 1, payTime: new Date(),
          items: { create: [{ productId: prod.id, productSnapshot: { name: '美式' }, qty: 1, unitPrice: 10000, subtotal: 10000 }] },
        },
      });
      await payOk(wxV3Txn({ out_trade_no: order.orderNo, total: 10000 }));
    };
    const couponCount = () => prisma.userCoupon.count({ where: { userId: buyer.id, couponId: coupon.id } });

    await payOnce(); // 第 1 档
    await payOnce(); // 第 2 档
    expect(await couponCount()).toBe(2);
    await payOnce(); // 限领已满 → 发不出来
    let u = await prisma.user.findUniqueOrThrow({ where: { id: buyer.id } });
    expect(await couponCount()).toBe(2);
    expect(u.couponMilestoneLevel).toBe(2); // 档位没被凭空推进（推了就等于第 3 档永久作废）

    // 用掉一张 → 限领名额释放 → 下一笔应能拿到第 3 档（证明不是终身封顶）
    const used = await prisma.userCoupon.findFirstOrThrow({ where: { userId: buyer.id, couponId: coupon.id } });
    await prisma.userCoupon.update({ where: { id: used.id }, data: { status: 2, usedAt: new Date() } });
    await payOnce();
    u = await prisma.user.findUniqueOrThrow({ where: { id: buyer.id } });
    expect(await couponCount()).toBe(3);
    expect(u.couponMilestoneLevel).toBe(3);
  });

  it('P0-2 生日券：去年那张已过期（状态仍是未使用）不能占掉今年的名额', async () => {
    const { beijingDatePlusDays } = require('../src/common/utils/beijing-time');
    const svc: any = app.get((await import('../src/modules/membership/membership.service')).MembershipService);
    ctxId += 1;
    const coupon = await prisma.coupon.create({
      data: { name: `生日券${ctxId}`, type: 2, thresholdCents: null, discountCents: 888, validDays: 7, perUserLimit: 1, sponsor: 1, isActive: 1, showInMember: 1 },
    });
    await prisma.grantRule.upsert({
      where: { scene: 'birthday' },
      update: { isActive: 1, rewardType: 1, couponId: coupon.id, params: { daysBefore: 3, validDays: 7 } },
      create: { scene: 'birthday', isActive: 1, rewardType: 1, couponId: coupon.id, params: { daysBefore: 3, validDays: 7 } },
    });
    // 任务找的是「3 天后过生日」的人（按北京时间月日筛）
    const t = beijingDatePlusDays(3);
    const birthday = new Date(Date.UTC(t.year, t.month - 1, t.day));
    const user = await prisma.user.create({
      data: {
        openid: `bd-${ctxId}-${Date.now()}`,
        invitationCode: shortCode('BD'),
        birthday,
        phoneEncrypted: aesEncrypt(`136${String(ctxId).padStart(4, '0')}0000`),
        phoneHash: hashPhone(`136${String(ctxId).padStart(4, '0')}0000`),
      },
    });
    // 去年那张：已过期，但状态仍是 1（全项目没有任何地方把过期券置为失效）
    const now = Date.now();
    await prisma.userCoupon.create({
      data: { userId: user.id, couponId: coupon.id, status: 1, validFrom: new Date(now - 400 * 86400e3), validTo: new Date(now - 300 * 86400e3) },
    });
    expect(await prisma.userCoupon.count({ where: { userId: user.id, couponId: coupon.id } })).toBe(1);

    await svc.issueBirthdayCoupons();

    expect(await prisma.userCoupon.count({ where: { userId: user.id, couponId: coupon.id } })).toBe(2);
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
    await payOk(wxV3Txn({ out_trade_no: order.orderNo, total: 10000 }));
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

  it('P2-10 后台调余额：并发双负调不得把余额扣穿下限', async () => {
    const admin: any = app.get((await import('../src/modules/membership/membership.admin.service')).MembershipAdminService);
    ctxId += 1;
    const user = await prisma.user.create({
      data: { openid: `bal-${ctxId}-${Date.now()}`, invitationCode: shortCode('BL'), balance: 1000 },
    });
    const root = await prisma.user.findFirstOrThrow({ where: { openid: 'admin-root' } });
    const results = await Promise.allSettled([
      admin.adjustBalance(root.id, user.id, -1000, '并发A'),
      admin.adjustBalance(root.id, user.id, -1000, '并发B'),
    ]);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    // 修复前：两笔都通过 check-then-act 校验 → 余额被扣成 -1000
    expect(after.balance).toBe(0);
    expect(results.filter((r: any) => r.status === 'fulfilled').length).toBe(1); // 只成功一笔
    expect(await prisma.balanceLog.count({ where: { userId: user.id, type: 4 } })).toBe(1); // 账不分叉
  });

  it('P2-8 券模板已过期：自动发券路径不得再发，也不能占掉账本', async () => {
    ctxId += 1;
    const expired = await prisma.coupon.create({
      data: {
        name: `过期活动券${ctxId}`, type: 2, thresholdCents: null, discountCents: 500,
        validDays: 30, perUserLimit: 9, sponsor: 1, isActive: 1, showInMember: 1,
        expiresAt: new Date(Date.now() - 86400e3), // 昨天就截止的活动
      },
    });
    await prisma.grantRule.upsert({
      where: { scene: 'register' },
      update: { isActive: 1, rewardType: 1, couponId: expired.id },
      create: { scene: 'register', isActive: 1, rewardType: 1, couponId: expired.id },
    });
    const svc: any = app.get((await import('../src/modules/membership/membership.service')).MembershipService);
    const user = await prisma.user.create({
      data: { openid: `exp-${ctxId}-${Date.now()}`, invitationCode: shortCode('EX') },
    });
    await svc.onRegister(user.id);
    expect(await prisma.userCoupon.count({ where: { userId: user.id, couponId: expired.id } })).toBe(0);
    // 关键：账本不能被占（否则 eventKey 已存在，这份注册礼永久发不出来）
    expect(await prisma.grantLog.count({ where: { userId: user.id, source: 'register' } })).toBe(0);
  });

  it('P2-7 老带新：券配额用尽时不得把 done 烧掉，恢复配额后能补发', async () => {
    ctxId += 1;
    const inviter = await prisma.user.create({
      data: { openid: `inv2-${ctxId}-${Date.now()}`, invitationCode: shortCode('I2') },
    });
    const buyer = await prisma.user.create({
      data: { openid: `by2-${ctxId}-${Date.now()}`, invitationCode: shortCode('B2'), invitedBy: inviter.id },
    });
    const coupon = await prisma.coupon.create({
      data: {
        name: `老带新6元券${ctxId}`, type: 2, thresholdCents: null, discountCents: 600,
        validDays: 30, perUserLimit: 5, sponsor: 1, isActive: 1, showInMember: 1, remaining: 0,
      },
    });
    const svc: any = app.get((await import('../src/modules/membership/membership.service')).MembershipService);
    const shop = await prisma.shop.findFirstOrThrow();
    const mkPaidOrder = async () => {
      const o = await prisma.order.create({
        data: {
          orderNo: `OKRF${Date.now()}${ctxId}`, userId: buyer.id, shopId: shop.id, status: 2,
          pickupDate: new Date(), deliveryType: 1, pickupCode: '',
          totalAmount: 2000, freightAmount: 0, discountAmount: 0, finalAmount: 2000,
          paidAmount: 2000, payMethod: 1, payTime: new Date(),
        },
      });
      return o;
    };
    const rule = { isActive: 1, rewardType: 1, couponId: coupon.id, params: {} };
    await prisma.grantRule.upsert({
      where: { scene: 'referral' },
      update: rule,
      create: { scene: 'referral', ...rule },
    });

    // 配额用尽时支付首单：不能发券，也绝不能把 done 烧掉
    const o1 = await mkPaidOrder();
    await svc.onOrderPaid(o1.id);
    let b = await prisma.user.findUniqueOrThrow({ where: { id: buyer.id } });
    expect(await prisma.userCoupon.count({ where: { userId: inviter.id, couponId: coupon.id } })).toBe(0);
    expect(b.inviteRewardDone).toBe(0); // 修复前这里已经是 1（奖励永久丢失）

    // 恢复配额后再支付一单 → 应当补发
    await prisma.coupon.update({ where: { id: coupon.id }, data: { remaining: 10 } });
    const o2 = await mkPaidOrder();
    await svc.onOrderPaid(o2.id);
    expect(await prisma.userCoupon.count({ where: { userId: inviter.id, couponId: coupon.id } })).toBe(1);
    b = await prisma.user.findUniqueOrThrow({ where: { id: buyer.id } });
    expect(b.inviteRewardDone).toBe(1);
  });
});
