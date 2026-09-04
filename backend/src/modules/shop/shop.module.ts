import { Module } from '@nestjs/common';
import { ShopController } from './shop.controller';
import { ShopService } from './shop.service';
import { OrderModule } from '../order/order.module';

@Module({
  controllers: [ShopController],
  imports: [OrderModule],
  providers: [ShopService],
  exports: [ShopService],
})
export class ShopModule {}