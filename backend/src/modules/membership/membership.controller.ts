import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { IsInt, IsOptional, IsString } from 'class-validator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { MembershipService } from './membership.service';

class ExchangeDto {
  @IsInt() templateId: number;
}

class PointsDto {
  @IsOptional() @IsString() reason?: string;
}

@Controller('member')
@UseGuards(JwtAuthGuard)
export class MembershipController {
  constructor(private membership: MembershipService) {}

  @Get('me')
  me(@CurrentUser() u: any) {
    return this.membership.getMe(u.id);
  }

  @Get('points/logs')
  pointLogs(@CurrentUser() u: any, @Query('page') page = '1', @Query('pageSize') ps = '20', @Query('reason') reason?: string) {
    return this.membership.listPointLogs(u.id, Number(page) || 1, Math.min(50, Number(ps) || 20), reason || undefined);
  }

  @Get('coupons')
  myCoupons(@CurrentUser() u: any) {
    return this.membership.listMyCoupons(u.id);
  }

  /** 可领取的券模板（含已领数量，前端据此显示按钮状态） */
  @Get('coupons/available')
  availableCoupons(@CurrentUser() u: any) {
    return this.membership.listAvailableTemplates(u.id);
  }

  @Post('coupons/claim')
  claim(@CurrentUser() u: any, @Body() dto: ExchangeDto) {
    return this.membership.claimCoupon(u.id, dto.templateId);
  }

  /** 积分兑换券（type=3 兑换券；其他类型券按模板 pointsCost 配置走积分兑换） */
  @Post('coupons/exchange')
  exchange(@CurrentUser() u: any, @Body() dto: ExchangeDto) {
    return this.membership.exchangeCoupon(u.id, dto.templateId);
  }

  @Get('levels')
  levels() {
    return this.membership.listLevels();
  }
}
