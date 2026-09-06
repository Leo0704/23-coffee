import { Module } from '@nestjs/common';
import { OrderController } from './order.controller';
import { OrderService } from './order.service';
import { PaymentModule } from '../payment/payment.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { MemberModule } from '../member/member.module';
import { StockModule } from '../stock/stock.module';
import { MaterialModule } from '../material/material.module';

@Module({
  imports: [PaymentModule, DeliveryModule, MemberModule, StockModule, MaterialModule],
  controllers: [OrderController],
  providers: [OrderService],
  exports: [OrderService],
})
export class OrderModule {}