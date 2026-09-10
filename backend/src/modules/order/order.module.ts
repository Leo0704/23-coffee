import { Module } from '@nestjs/common';
import { OrderController } from './order.controller';
import { OrderService } from './order.service';
import { OrderCreateService } from './order-create.service';
import { OrderPayService } from './order-pay.service';
import { OrderCancelService } from './order-cancel.service';
import { PaymentModule } from '../payment/payment.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { StockModule } from '../stock/stock.module';
import { MaterialModule } from '../material/material.module';
import { forwardRef } from '@nestjs/common';
import { MembershipModule } from '../membership/membership.module';

@Module({
  imports: [forwardRef(() => MembershipModule), PaymentModule, DeliveryModule, StockModule, MaterialModule],
  controllers: [OrderController],
  providers: [OrderService, OrderCreateService, OrderPayService, OrderCancelService],
  exports: [OrderService],
})
export class OrderModule {}