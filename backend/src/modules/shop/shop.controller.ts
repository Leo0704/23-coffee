import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { IsString } from 'class-validator';
import { ShopService } from './shop.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';

class CloseDayDto {
  @IsString() date: string;
  @IsString() reason: string;
}

class ReopenDayDto {
  @IsString() date: string;
}

@Controller('shops')
export class ShopController {
  constructor(private shop: ShopService) {}

  @Public()
  @Get(':id')
  detail(@Param('id', ParseIntPipe) id: number) {
    return this.shop.detail(id);
  }

  @Public()
  @Get(':id/products')
  products(@Param('id', ParseIntPipe) id: number, @Query('category') category?: string) {
    return this.shop.products(id, category ? Number(category) || undefined : undefined);
  }

  @Public()
  @Get(':id/dine')
  dineTable(@Param('id', ParseIntPipe) id: number, @Query('table') table: string) {
    // 扫桌码入口：小程序拿到 scene 后调它确认桌号。table 缺失/非法时由 service 返回 valid:false，
    // 不走 ParseIntPipe（那样会直接 400，小程序只能看到一个没有说明的报错）
    return this.shop.checkTable(id, Number(table));
  }

  @Public()
  @Get(':id/capacity')
  capacityMonth(@Param('id', ParseIntPipe) id: number, @Query('month') month: string) {
    if (!month || !/^\d{4}-\d{2}$/.test(month)) throw new BizError(ErrorCode.VALIDATION_ERROR, '月份格式错误');
    return this.shop.capacityMonth(id, month);
  }

  @Public()
  @Get(':id/capacity/:date')
  capacityDay(@Param('id', ParseIntPipe) id: number, @Param('date') date: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new BizError(ErrorCode.VALIDATION_ERROR, '日期格式错误');
    return this.shop.capacityDay(id, date);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/close-day')
  closeDay(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: CloseDayDto) {
    return this.shop.closeDay(u.id, id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/reopen-day')
  reopenDay(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ReopenDayDto) {
    return this.shop.reopenDay(u.id, id, dto.date);
  }
}