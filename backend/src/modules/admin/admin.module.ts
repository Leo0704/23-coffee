import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { ProductModule } from '../product/product.module';
import { OrderModule } from '../order/order.module';
import { ShopModule } from '../shop/shop.module';
import { MemberModule } from '../member/member.module';

@Module({
  imports: [ProductModule, OrderModule, ShopModule, MemberModule],
  controllers: [AdminController],
  providers: [AdminService],
  exports: [AdminService],
})
export class AdminModule {}