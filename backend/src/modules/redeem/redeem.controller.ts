import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { IsInt } from 'class-validator';
import { RedeemService } from './redeem.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { Public } from '../../common/decorators/public.decorator';

class RedeemDto {
  @IsInt() itemId: number;
}

@Controller('redeems')
@UseGuards(JwtAuthGuard)
export class RedeemController {
  constructor(private svc: RedeemService) {}

  // 积分商城条目（公开：未登录也能浏览活动）
  @Public()
  @Get('items')
  items() {
    return this.svc.listItems(true);
  }

  // 兑换
  @Post()
  redeem(@CurrentUser() u: any, @Body() dto: RedeemDto) {
    return this.svc.redeem(u.id, dto.itemId);
  }

  // 我的兑换记录
  @Get('mine')
  mine(@CurrentUser() u: any, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    return this.svc.myRedeems(u.id, Number(page) || 1, Number(ps) || 20);
  }
}
