import { Controller, Get } from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { MemberService } from './member.service';

// 抽奖公开信息：入口显隐判断（不登录即可查）
@Controller()
export class LotteryPublicController {
  constructor(private member: MemberService) {}

  @Public()
  @Get('lottery/status')
  status() {
    return this.member.getLotteryStatus();
  }

  @Public()
  @Get('member/gameplay')
  gameplay() {
    return this.member.listGameplay();
  }
}
