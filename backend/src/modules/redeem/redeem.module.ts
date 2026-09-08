import { Module } from '@nestjs/common';
import { RedeemController } from './redeem.controller';
import { RedeemService } from './redeem.service';
import { MemberModule } from '../member/member.module';
import { MaterialModule } from '../material/material.module';

@Module({
  imports: [MemberModule, MaterialModule],
  controllers: [RedeemController],
  providers: [RedeemService],
  exports: [RedeemService],
})
export class RedeemModule {}
