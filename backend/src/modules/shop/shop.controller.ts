import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { IsInt, IsOptional, IsString } from 'class-validator';
import { ShopService } from './shop.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { Errors } from '../../common/utils/business';

class CapacityRuleDto {
  @IsInt() type: number;
  @IsOptional() weekday?: number;
  @IsOptional() specificDate?: string;
  @IsInt() maxCapacity: number;
  @IsOptional() @IsInt() enabled?: number;
  @IsOptional() @IsString() note?: string;
}

class CloseDayDto {
  @IsString() date: string;
  @IsString() reason: string;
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
  @Get(':id/reviews')
  reviews(@Param('id', ParseIntPipe) id: number, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    return this.shop.reviews(id, Number(page) || 1, Number(ps) || 20);
  }

  @Public()
  @Get(':id/capacity')
  capacityMonth(@Param('id', ParseIntPipe) id: number, @Query('month') month: string) {
    if (!month || !/^\d{4}-\d{2}$/.test(month)) throw Errors.paramInvalid('月份格式错误');
    return this.shop.capacityMonth(id, month);
  }

  @Public()
  @Get(':id/capacity/:date')
  capacityDay(@Param('id', ParseIntPipe) id: number, @Param('date') date: string) {
    return this.shop.capacityDay(id, date);
  }

  @UseGuards(JwtAuthGuard)
  @Get(':id/capacity-rules')
  rules(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.shop.listRules(u.id, id);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/capacity-rules')
  addRule(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: CapacityRuleDto) {
    return this.shop.addRule(u.id, id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/capacity-rules/:rid')
  updateRule(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Param('rid', ParseIntPipe) rid: number, @Body() dto: CapacityRuleDto) {
    return this.shop.updateRule(u.id, id, rid, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete(':id/capacity-rules/:rid')
  delRule(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Param('rid', ParseIntPipe) rid: number) {
    return this.shop.delRule(u.id, id, rid);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/close-day')
  closeDay(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: CloseDayDto) {
    return this.shop.closeDay(u.id, id, dto);
  }
}