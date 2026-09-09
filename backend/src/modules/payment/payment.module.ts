import { Module } from '@nestjs/common';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { QueueModule } from '../../common/queue/queue.module';
import { NotificationModule } from '../notification/notification.module';
import { MembershipModule } from '../membership/membership.module';

@Module({
  imports: [QueueModule, NotificationModule, MembershipModule],
  controllers: [PaymentController],
  providers: [PaymentService],
  exports: [PaymentService],
})
export class PaymentModule {}