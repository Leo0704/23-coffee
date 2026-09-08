import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { IsInt } from 'class-validator';
import { RechargeService } from './recharge.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { Public } from '../../common/decorators/public.decorator';

class CreateRechargeDto {
  @IsInt() tierId: number;
}

@Controller('recharges')
@UseGuards(JwtAuthGuard)
export class RechargeController {
  constructor(private recharge: RechargeService) {}

  // 充值档位公开可见（拉新展示：未登录也能看活动），实际充值仍需登录
  @Public()
  @Get('tiers')
  tiers() {
    return this.recharge.listTiers();
  }

  @Post()
  create(@CurrentUser() u: any, @Body() dto: CreateRechargeDto) {
    return this.recharge.create(u.id, dto.tierId);
  }

  @Post(':id/pay')
  pay(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.recharge.pay(u.id, id);
  }

  @Get('mine')
  mine(@CurrentUser() u: any, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    return this.recharge.myRecharges(u.id, Number(page) || 1, Number(ps) || 20);
  }
}
