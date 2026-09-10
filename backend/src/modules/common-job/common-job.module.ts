import { Module } from '@nestjs/common';
import { JobService } from './job.service';
import { PaymentModule } from '../payment/payment.module';
import { OrderModule } from '../order/order.module';
import { StockModule } from '../stock/stock.module';
import { MaterialModule } from '../material/material.module';
import { MembershipModule } from '../membership/membership.module';

@Module({
  imports: [PaymentModule, OrderModule, StockModule, MaterialModule, MembershipModule],
  providers: [JobService],
  exports: [JobService],
})
export class CommonJobModule {}