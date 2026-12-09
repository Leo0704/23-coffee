import { Controller, Get } from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { MembershipService } from './membership.service';

@Controller()
export class MembershipPublicController {
  constructor(private membership: MembershipService) {}

  @Public()
  @Get('lottery/status')
  status() {
    return this.membership.getLotteryStatus();
  }

  @Public()
  @Get('member/gameplay')
  gameplay() {
    return this.membership.listGameplay();
  }
}
