import { Module } from '@nestjs/common';
import { MembershipService } from './membership.service';
import { MembershipWorker } from './membership.worker';
import { MembershipController } from './membership.controller';

@Module({
  controllers: [MembershipController],
  providers: [MembershipService, MembershipWorker],
  exports: [MembershipService],
})
export class MembershipModule {}
