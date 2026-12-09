import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { OrderService } from './order.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { MAX_TABLE_NO } from '../../common/utils/dine';

class OrderItemDto {
  @IsInt() @Min(1) productId: number;
  @IsOptional() @IsString() specName?: string;
  @IsInt() @Min(1) @Max(999) qty: number;
  @IsOptional() customOptions?: any;
  // 冰热：1=热 2=冰（0=不传/不分，商品自己决定能卖什么）；豆子：1=豆① 2=豆②（0=不传）
  @IsOptional() @IsInt() @Min(0) @Max(2) temp?: number;
  @IsOptional() @IsInt() @Min(0) @Max(2) bean?: number;
  // 混合下单：单个商品可自带交付日期/时段（不同商品不同交付日 → 拆成多张子单）。不传则用整单 pickupDate
  @IsOptional() @IsString() pickupDate?: string;
  @IsOptional() pickupTimeStart?: string;
  @IsOptional() pickupTimeEnd?: string;
  // 会员免费杯：本行标记 true = 用一张免费杯抵这一件（服务端仍校验会员资格/商品标签/杯余额）
  @IsOptional() @IsBoolean() freeCup?: boolean;
}

class PreviewDto {
  @IsInt() shopId: number;
  // 行数上限：不设上限时登录用户可提交数千行 × qty 999 的购物车，preview 逐行查库形成慢查询 DoS
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];
  @IsOptional() @IsString() pickupDate?: string;
  @IsInt() deliveryType: number;
  @IsOptional() @IsInt() serveType?: number; // 消费方式：1堂食 2打包 3外卖（不传按打包）
  // 堂食桌号：扫桌码下单带入；不传=没扫码（旧行为）。
  // 上限与桌数/小程序码 scene 同一个 999（见 dine.ts MAX_TABLE_NO），在 DTO 就挡掉，
  // 不必等 normalizeTableNo 才报错、白跑一次下单。
  @IsOptional() @IsInt() @Min(1) @Max(MAX_TABLE_NO) tableNo?: number;
  @IsOptional() @IsInt() addressId?: number;
  @IsOptional() pickupTimeStart?: string;
  @IsOptional() pickupTimeEnd?: string;
  @IsOptional() @IsString() notes?: string;
}

class CreateOrderDto extends PreviewDto {}

class CancelDto {
  @IsOptional() @IsString() reason?: string;
}

class ChangeStatusDto {
  @IsInt() status: number;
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

  // 混合单试算（只读不建单）：拆组逐子单算运费/金额，前端下单前展示真实费用与拦截不足起送价
  @Post('group/preview')
  previewGroup(@CurrentUser() u: any, @Body() dto: CreateOrderDto) {
    return this.orders.previewGroup(u.id, dto);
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

  // 余额支付：扣余额 + 置已付 + 流水同事务（与微信回调并列的已付出口，会员奖励同样生效）
  @Post(':id/pay-balance')
  payBalance(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.payWithBalance(u.id, id);
  }

  @Post('group/:id/pay')
  payGroup(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.payGroup(u.id, id);
  }

  // 余额支付混合单：整组扣一次余额，组内待付子单一并激活（与微信组回调同口径）
  @Post('group/:id/pay-balance')
  payGroupBalance(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.payGroupWithBalance(u.id, id);
  }

  @Post('group/:id/cancel')
  cancelGroup(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.cancelGroup(u.id, id);
  }

  // 组合单详情（混合单：一次付款拆多张子单）
  @Get('group/:id')
  groupDetail(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.groupDetail(u.id, id);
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