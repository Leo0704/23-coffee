import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { IsInt, IsOptional, IsString } from 'class-validator';
import { StockService } from './stock.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { Errors, isAdmin } from '../../common/utils/business';

class SetStockDto {
  @IsInt() stock: number;
  @IsOptional() @IsString() note?: string;
}

class SetQuotaDto {
  @IsInt() dailyQuota: number;
}

@Controller('stock')
export class StockController {
  constructor(private stock: StockService) {}

  @UseGuards(JwtAuthGuard)
  @Get('overview')
  overview(@CurrentUser() u: any) {
    if (!isAdmin(u)) throw Errors.noPermission();
    return this.stock.overview();
  }

  @UseGuards(JwtAuthGuard)
  @Get('logs')
  logs(
    @CurrentUser() u: any,
    @Query('productId') productId?: string,
    @Query('page') page = '1',
    @Query('pageSize') ps = '20',
  ) {
    if (!isAdmin(u)) throw Errors.noPermission();
    return this.stock.logs(productId ? Number(productId) : undefined, Number(page) || 1, Number(ps) || 20);
  }

  @UseGuards(JwtAuthGuard)
  @Post('products/:id')
  setStock(
    @CurrentUser() u: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetStockDto,
  ) {
    if (!isAdmin(u)) throw Errors.noPermission();
    return this.stock.setStock(id, dto.stock, u.id, dto.note);
  }

  @UseGuards(JwtAuthGuard)
  @Post('products/:id/quota')
  setQuota(
    @CurrentUser() u: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetQuotaDto,
  ) {
    if (!isAdmin(u)) throw Errors.noPermission();
    return this.stock.setQuota(id, dto.dailyQuota);
  }
}
