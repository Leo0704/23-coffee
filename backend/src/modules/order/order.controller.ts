import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { IsArray, IsInt, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { OrderService } from './order.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';

class OrderItemDto {
  @IsInt() @Min(1) productId: number;
  @IsOptional() @IsString() specName?: string;
  @IsInt() @Min(1) @Max(999) qty: number;
  @IsOptional() customOptions?: any;
}

class PreviewDto {
  @IsInt() shopId: number;
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];
  @IsString() pickupDate: string;
  @IsInt() deliveryType: number;
  @IsOptional() @IsInt() addressId?: number;
  @IsOptional() @IsInt() couponId?: number;
  @IsOptional() @IsInt() isGift?: number;
  @IsOptional() @IsString() giftToPhone?: string;
  @IsOptional() @IsString() giftMessage?: string;
  @IsOptional() @IsString() giftFont?: string;
  @IsOptional() pickupTimeStart?: string;
  @IsOptional() pickupTimeEnd?: string;
  @IsOptional() @IsString() notes?: string;
}

class CreateOrderDto extends PreviewDto {}

class CancelDto {
  @IsOptional() @IsString() reason?: string;
}

class ReviewDto {
  @IsInt() @Min(1) @Max(5) rating: number;
  @IsOptional() @IsString() content?: string;
  @IsOptional() images?: string[];
}

class ReplyDto {
  @IsString() reply: string;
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

  @Get()
  list(@CurrentUser() u: any, @Query('status') status?: string, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    return this.orders.list(u.id, status, Number(page) || 1, Number(ps) || 20);
  }

  @Get(':id')
  detail(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.detail(u.id, id);
  }

  @Post(':id/pay')
  pay(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.pay(u.id, id);
  }

  @Post(':id/cancel')
  cancel(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: CancelDto) {
    return this.orders.cancel(u.id, id, dto.reason);
  }

  @Post(':id/confirm-receipt')
  confirm(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.confirmReceipt(u.id, id);
  }

  @Post(':id/review')
  review(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ReviewDto) {
    return this.orders.review(u.id, id, dto);
  }

  @Post(':id/review/reply')
  reply(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ReplyDto) {
    return this.orders.replyReview(u.id, id, dto.reply);
  }

  @Post(':id/progress')
  progress(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ProgressDto) {
    return this.orders.addProgress(u.id, id, dto);
  }

  @Get(':id/progress')
  progressList(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.orders.listProgress(u.id, id);
  }

  @Post(':id/refund')
  refund(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: RefundDto) {
    return this.orders.applyRefund(u.id, id, dto);
  }

  @Post(':id/refund/agree')
  agreeRefund(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: RefundActDto) {
    return this.orders.agreeRefund(u.id, id, dto.note);
  }

  @Post(':id/refund/reject')
  rejectRefund(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: RefundActDto) {
    return this.orders.rejectRefund(u.id, id, dto.note);
  }

  @Post(':id/status')
  changeStatus(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ChangeStatusDto) {
    return this.orders.changeStatus(u.id, id, dto.status, dto.note);
  }
}