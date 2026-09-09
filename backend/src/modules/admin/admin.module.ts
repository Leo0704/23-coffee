import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminStatsService } from './admin-stats.service';
import { AdminOpsService } from './admin-ops.service';
import { ProductModule } from '../product/product.module';
import { OrderModule } from '../order/order.module';
import { ShopModule } from '../shop/shop.module';

@Module({
  imports: [ProductModule, OrderModule, ShopModule],
  controllers: [AdminController],
  providers: [AdminService, AdminStatsService, AdminOpsService],
  exports: [AdminService],
})
export class AdminModule {}