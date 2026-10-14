import { Module } from '@nestjs/common';
import { ShopController } from './shop.controller';
import { ShopService } from './shop.service';
import { DineCodeService } from './dine-code.service';
import { OrderModule } from '../order/order.module';

@Module({
  controllers: [ShopController],
  imports: [OrderModule],
  providers: [ShopService, DineCodeService],
  exports: [ShopService, DineCodeService],
})
export class ShopModule {}