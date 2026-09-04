import { Module } from '@nestjs/common';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { MemberModule } from '../member/member.module';
import { QueueModule } from '../../common/queue/queue.module';
import { NotificationModule } from '../notification/notification.module';

@Module({
  imports: [MemberModule, QueueModule, NotificationModule],
  controllers: [PaymentController],
  providers: [PaymentService],
  exports: [PaymentService],
})
export class PaymentModule {}