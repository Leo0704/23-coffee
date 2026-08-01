import { Module } from '@nestjs/common';
import { JobService } from './job.service';
import { NotificationModule } from '../notification/notification.module';
import { PaymentModule } from '../payment/payment.module';

@Module({
  imports: [NotificationModule, PaymentModule],
  providers: [JobService],
  exports: [JobService],
})
export class CommonJobModule {}