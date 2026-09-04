import { Module } from '@nestjs/common';
import { JobService } from './job.service';
import { NotificationModule } from '../notification/notification.module';
import { PaymentModule } from '../payment/payment.module';
import { MemberModule } from '../member/member.module';
import { OrderModule } from '../order/order.module';

@Module({
  imports: [NotificationModule, PaymentModule, MemberModule, OrderModule],
  providers: [JobService],
  exports: [JobService],
})
export class CommonJobModule {}