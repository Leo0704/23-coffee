import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { IsArray, IsInt, IsOptional, IsString } from 'class-validator';
import { AdminService } from './admin.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { Errors, isAdmin } from '../../common/utils/business';

class AdminLoginDto {
  @IsString() username: string;
  @IsString() password: string;
}

class ShopDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() cover?: string;
  @IsOptional() @IsString() logo?: string;
  @IsOptional() @IsString() bio?: string;
  @IsOptional() @IsString() story?: string;
  @IsOptional() @IsString() city?: string;
  @IsOptional() @IsString() address?: string;
  @IsOptional() @IsString() contactPhone?: string;
  @IsOptional() @IsInt() minBookHours?: number;
  @IsOptional() pickupSlots?: any;
  @IsOptional() pickupStart?: string;
  @IsOptional() pickupEnd?: string;
  @IsOptional() @IsArray() fillingOptions?: string[];
  @IsOptional() deliveryRadiusKm?: number;
  @IsOptional() @IsInt() deliveryFeePerKm?: number;
  @IsOptional() @IsInt() minDeliveryAmount?: number;
}

class ProductDto {
  @IsString() name: string;
  @IsInt() category: number;
  @IsOptional() @IsString() subtitle?: string;
  @IsOptional() @IsString() description?: string;
  @IsArray() mainImages: string[];
  @IsInt() basePrice: number;
  @IsOptional() @IsInt() stock?: number;
  @IsOptional() onSaleAt?: string;
  @IsOptional() @IsInt() minBookHours?: number;
  @IsInt() specType: number;
  @IsOptional() specConfig?: any;
  @IsOptional() @IsInt() calorieTotal?: number;
  @IsOptional() @IsInt() caloriePer100g?: number;
  @IsOptional() @IsInt() weightGrams?: number;
  @IsOptional() allergens?: string[];
  @IsOptional() customOptions?: any;
  @IsOptional() @IsInt() sortOrder?: number;
}

class ChangeStatusDto {
  @IsInt() status: number;
  @IsOptional() @IsString() note?: string;
}

class ProgressDto {
  @IsOptional() @IsString() photoUrl?: string;
  @IsString() content: string;
  @IsInt() stage: number;
}

class CouponDto {
  @IsString() name: string;
  @IsInt() type: number;
  @IsOptional() @IsInt() thresholdCents?: number;
  @IsInt() discountCents: number;
  @IsInt() validDays: number;
  @IsOptional() @IsInt() totalQuota?: number;
  @IsOptional() @IsInt() perUserLimit?: number;
  @IsOptional() expiresAt?: string;
}

class LotteryPrizeDto {
  @IsString() name: string;
  @IsInt() type: number;
  @IsOptional() @IsInt() thresholdCents?: number;
  @IsInt() discountCents: number;
  @IsInt() validDays: number;
  @IsInt() weight: number;
  @IsOptional() @IsInt() sortOrder?: number;
}

class NotifyDto {
  @IsOptional() userIds?: number[];
  @IsString() title: string;
  @IsOptional() @IsString() content?: string;
  @IsOptional() @IsInt() type?: number;
  @IsOptional() @IsString() link?: string;
}

@Controller('admin')
export class AdminController {
  constructor(private admin: AdminService) {}

  @Public()
  @Post('auth/login')
  login(@Body() dto: AdminLoginDto) {
    return this.admin.login(dto.username, dto.password);
  }

  @UseGuards(JwtAuthGuard)
  @Get('dashboard')
  dashboard(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.dashboard();
  }

  @UseGuards(JwtAuthGuard)
  @Get('stats/overview')
  statsOverview(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.statsOverview();
  }

  @UseGuards(JwtAuthGuard)
  @Get('shop')
  getShop(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.getShop();
  }

  @UseGuards(JwtAuthGuard)
  @Patch('shop')
  updateShop(@CurrentUser() u: any, @Body() dto: ShopDto) {
    this.assertAdmin(u);
    return this.admin.updateShop(u.id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('products')
  listProducts(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.listProducts();
  }

  @UseGuards(JwtAuthGuard)
  @Get('products/:id')
  getProduct(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.getProduct(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('products')
  createProduct(@CurrentUser() u: any, @Body() dto: ProductDto) {
    this.assertAdmin(u);
    return this.admin.createProduct(u.id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('products/:id')
  updateProduct(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ProductDto) {
    this.assertAdmin(u);
    return this.admin.updateProduct(u.id, id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('products/:id/toggle')
  toggleProduct(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.toggleProduct(u.id, id);
  }

  @UseGuards(JwtAuthGuard)
  @Put('products/:id/ingredients')
  setProductIngredients(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: { items: { ingredientId: number; qty?: number; unit?: string }[] }) {
    this.assertAdmin(u);
    return this.admin.setProductIngredients(u.id, id, dto.items || []);
  }

  @UseGuards(JwtAuthGuard)
  @Get('orders')
  listOrders(
    @CurrentUser() u: any,
    @Query('status') status?: string,
    @Query('page') page = '1',
    @Query('pageSize') ps = '20',
  ) {
    this.assertAdmin(u);
    return this.admin.listOrders(status, Number(page), Number(ps));
  }

  @UseGuards(JwtAuthGuard)
  @Get('orders/:id')
  getOrder(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.getOrder(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('orders/:id/status')
  changeOrderStatus(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ChangeStatusDto) {
    this.assertAdmin(u);
    return this.admin.changeOrderStatus(u.id, id, dto.status, dto.note);
  }

  @UseGuards(JwtAuthGuard)
  @Post('orders/:id/progress')
  addOrderProgress(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ProgressDto) {
    this.assertAdmin(u);
    return this.admin.addOrderProgress(u.id, id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('works')
  listWorksAll(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.listWorksAll();
  }

  @UseGuards(JwtAuthGuard)
  @Get('coupons')
  listCoupons(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.listCoupons();
  }

  @UseGuards(JwtAuthGuard)
  @Post('coupons')
  createCoupon(@CurrentUser() u: any, @Body() dto: CouponDto) {
    this.assertAdmin(u);
    return this.admin.createCoupon(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('coupons/:id')
  updateCoupon(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: CouponDto) {
    this.assertAdmin(u);
    return this.admin.updateCoupon(id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('coupons/:id/toggle')
  toggleCoupon(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.toggleCoupon(id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('lottery-prizes')
  listLotteryPrizes(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.listLotteryPrizes();
  }

  @UseGuards(JwtAuthGuard)
  @Post('lottery-prizes')
  createLotteryPrize(@CurrentUser() u: any, @Body() dto: LotteryPrizeDto) {
    this.assertAdmin(u);
    return this.admin.createLotteryPrize(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('lottery-prizes/:id')
  updateLotteryPrize(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: LotteryPrizeDto) {
    this.assertAdmin(u);
    return this.admin.updateLotteryPrize(id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('lottery-prizes/:id/toggle')
  toggleLotteryPrize(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.toggleLotteryPrize(id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('users')
  listUsers(@CurrentUser() u: any, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    this.assertAdmin(u);
    return this.admin.listUsers(Number(page) || 1, Number(ps) || 20);
  }

  @UseGuards(JwtAuthGuard)
  @Post('notifications')
  pushNotification(@CurrentUser() u: any, @Body() dto: NotifyDto) {
    this.assertAdmin(u);
    return this.admin.pushNotification(dto);
  }

  private assertAdmin(u: any) {
    if (!isAdmin(u)) throw Errors.noPermission();
  }
}
