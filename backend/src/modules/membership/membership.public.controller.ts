import { Controller, Get, Param, ParseIntPipe, Post, UseGuards } from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { MembershipService } from './membership.service';

@Controller()
export class MembershipPublicController {
  constructor(private membership: MembershipService) {}

  @Public()
  @Get('lottery/status')
  status() {
    return this.membership.getLotteryStatus();
  }

  @UseGuards(JwtAuthGuard)
  @Post('lottery/gifts/:logId/claim')
  claimGift(@CurrentUser() u: any, @Param('logId', ParseIntPipe) logId: number) {
    return this.membership.claimGift(u.id, logId);
  }

  @Public()
  @Get('member/gameplay')
  gameplay() {
    return this.membership.listGameplay();
  }
}
