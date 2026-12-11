import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';

import { PrismaModule } from './common/prisma/prisma.module';
import { RedisModule } from './common/redis/redis.module';
import { QueueModule } from './common/queue/queue.module';
import { HealthModule } from './common/health/health.module';
import { RateLimitMiddleware } from './common/middleware/rate-limit.middleware';
import { IdempotencyMiddleware } from './common/middleware/idempotency.middleware';
import { TraceMiddleware } from './common/middleware/trace.middleware';

import { AuthModule } from './modules/auth/auth.module';
import { UserModule } from './modules/user/user.module';
import { ShopModule } from './modules/shop/shop.module';
import { ProductModule } from './modules/product/product.module';
import { CategoryModule } from './modules/category/category.module';
import { StockModule } from './modules/stock/stock.module';
import { OrderModule } from './modules/order/order.module';
import { PaymentModule } from './modules/payment/payment.module';
import { DeliveryModule } from './modules/delivery/delivery.module';
import { UploadModule } from './modules/upload/upload.module';
import { AdminModule } from './modules/admin/admin.module';
import { CommonJobModule } from './modules/common-job/common-job.module';
import { NotificationModule } from './modules/notification/notification.module';
import { MembershipModule } from './modules/membership/membership.module';
import { MarketingModule } from './modules/marketing/marketing.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    PrismaModule,
    RedisModule,
    QueueModule,
    HealthModule,
    AuthModule,
    UserModule,
    ShopModule,
    CategoryModule,
    StockModule,
    ProductModule,
    OrderModule,
    PaymentModule,
    DeliveryModule,
    UploadModule,
    AdminModule,
    NotificationModule,
    MembershipModule,
    MarketingModule,
    CommonJobModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      // 链路追踪：最先执行，给每个请求分配 traceId 并写进日志上下文
      .apply(TraceMiddleware)
      .forRoutes('*');
    consumer
      // 全局限流：所有 POST 请求按 IP 限速（登录、下单、支付回调等）；公开 GET 走中间件内的宽松独立池
      .apply(RateLimitMiddleware)
      .forRoutes({ path: '*', method: RequestMethod.POST });
    consumer
      .apply(RateLimitMiddleware)
      .forRoutes({ path: '*', method: RequestMethod.GET });
    consumer
      // 幂等中间件：客户端带 Idempotency-Key 头时，重复提交只执行一次（防双击重复下单）
      .apply(IdempotencyMiddleware)
      .forRoutes({ path: '*', method: RequestMethod.POST });
  }
}
