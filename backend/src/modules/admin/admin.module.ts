import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminStatsService } from './admin-stats.service';
import { AdminMembershipService } from './admin-membership.service';
import { AdminOpsService } from './admin-ops.service';
import { ProductModule } from '../product/product.module';
import { OrderModule } from '../order/order.module';
import { ShopModule } from '../shop/shop.module';
import { MembershipModule } from '../membership/membership.module';

@Module({
  imports: [ProductModule, OrderModule, ShopModule, MembershipModule],
  controllers: [AdminController],
  providers: [AdminService, AdminStatsService, AdminOpsService, AdminMembershipService],
  exports: [AdminService],
})
export class AdminModule {}