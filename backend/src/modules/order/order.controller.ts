import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { IsArray, IsBoolean, IsInt, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { OrderService } from './order.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';

class OrderItemDto {
  @IsInt() @Min(1) productId: number;
  @IsOptional() @IsString() specName?: string;
  @IsInt() @Min(1) @Max(999) qty: number;
  @IsOptional() customOptions?: any;
  // 混合下单：单个商品可自带交付日期/时段（不同商品不同交付日 → 拆成多张子单）。不传则用整单 pickupDate
  @IsOptional() @IsString() pickupDate?: string;
  @IsOptional() pickupTimeStart?: string;
  @IsOptional() pickupTimeEnd?: string;
}

class PreviewDto {
  @IsInt() shopId: number;
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];
  @IsOptional() @IsString() pickupDate?: string;
  @IsInt() deliveryType: number;
  @IsOptional() @IsInt() serveType?: number; // 消费方式：1堂食 2打包 3外卖（不传=兼容老客户端，按打包）
  @IsOptional() @IsInt() addressId?: number;
  @IsOptional() @IsInt() couponId?: number;
  @IsOptional() @IsBoolean() usePoints?: boolean;
  @IsOptional() pickupTimeStart?: string;
  @IsOptional() pickupTimeEnd?: string;
  @IsOptional() @IsString() notes?: string;
}

class CreateOrderDto extends PreviewDto {}

class CancelDto {
  @IsOptional() @IsString() reason?: string;
}

class ProgressDto {
  @IsOptional() @IsString() photoUrl?: string;
  @IsString() content: string;
  @IsInt() stage: number;
}

class RefundDto {
  @IsString() reason: string;
  @IsOptional() evidence?: string[];
  @IsOptional() @IsInt() refundAmount?: number;
}

class ChangeStatusDto {
  @IsInt() status: number;
  @IsOptional() @IsString() note?: string;
}

class RefundActDto {
  @IsOptional() @IsString() note?: string;
}

@Controller('orders')
@UseGuards(JwtAuthGuard)
export class OrderController {
  constructor(private orders: OrderService) {}

  @Post('preview')
  preview(@CurrentUser() u: any, @Body() dto: PreviewDto) {
    return this.orders.preview(u.id, dto);
  }

  @Post()
  create(@CurrentUser() u: any, @Body() dto: CreateOrderDto) {
    return this.orders.create(u.id, dto);
  }

  // 混合下单：一次提交含多个交付日(如咖啡今天+蛋糕周六) → 后端拆多张子单并入合并支付组，一次付款
  @Post('group')
  createGroup(@CurrentUser() u: any, @Body() dto: CreateOrderDto) {
    return this.orders.createGroup(u.id, dto);
  }

  @Get()
  list(@CurrentUser() u: any, @Query('status') status?: string, @Query('page') page = '1', @Query('pageSize') ps = '20', @Query('excludeGroups') eg = '') {
    const ex = String(eg || '').split(',').map((s) => Number(s)).filter((n) => Number.isInteger(n));
    return this.orders.list(u.id, status, Number(page) || 1, Number(ps) || 20, ex);
  }

  @Get(':id')
  detail(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.detail(u.id, id);
  }

  @Post(':id/pay')
  pay(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.pay(u.id, id);
  }

  @Post('group/:id/pay')
  payGroup(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.payGroup(u.id, id);
  }

  @Post('group/:id/pay-balance')
  payGroupBalance(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.payGroupWithBalance(u.id, id);
  }

  @Post('group/:id/cancel')
  cancelGroup(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: CancelDto) {
    return this.orders.cancelGroup(u.id, id, dto.reason);
  }

  // 组合单详情（混合单：一次付款拆多张子单）
  @Get('group/:id')
  groupDetail(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.groupDetail(u.id, id);
  }

  @Post(':id/pay-balance')
  payBalance(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.payWithBalance(u.id, id);
  }

  @Post(':id/cancel')
  cancel(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: CancelDto) {
    return this.orders.cancel(u.id, id, dto.reason);
  }

  @Post(':id/status')
  changeStatus(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ChangeStatusDto) {
    return this.orders.changeStatus(u.id, id, dto.status, dto.note);
  }
}