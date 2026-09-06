import { Module } from '@nestjs/common';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { MemberModule } from '../member/member.module';
import { MaterialModule } from '../material/material.module';
import { QueueModule } from '../../common/queue/queue.module';
import { NotificationModule } from '../notification/notification.module';

@Module({
  imports: [MemberModule, QueueModule, NotificationModule, MaterialModule],
  controllers: [PaymentController],
  providers: [PaymentService],
  exports: [PaymentService],
})
export class PaymentModule {}