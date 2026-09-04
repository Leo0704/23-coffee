import { Module } from '@nestjs/common';
import { MemberService } from './member.service';
import { LotteryPublicController } from './lottery.controller';

@Module({
  controllers: [LotteryPublicController],
  providers: [MemberService],
  exports: [MemberService],
})
export class MemberModule {}
