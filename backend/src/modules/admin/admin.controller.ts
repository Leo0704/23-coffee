import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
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
  // 店名/封面/Logo/城市/简介/开店故事已下线（前端固定），接口不再接受这些字段
  @IsOptional() @IsString() address?: string;
  @IsOptional() @IsString() contactPhone?: string;
  @IsOptional() @IsString() wechat?: string; // 来图定制展示给顾客复制的微信号
  @IsOptional() pickupSlots?: any;
  @IsOptional() @IsString() cutoffTime?: string; // 预定类截单 HH:mm
  @IsOptional() deliveryRadiusKm?: number;
  @IsOptional() @IsInt() deliveryFeePerKm?: number;
  @IsOptional() @IsInt() minDeliveryAmount?: number;
}

class ProductDto {
  @IsString() name: string;
  @IsInt() category: number; // 已废弃但保留必填过渡（旧列 NOT NULL），前端固定传 0
  @IsOptional() @IsInt() subCategory?: number;
  @IsOptional() @IsInt() categoryId?: number; // 新分类：小分类 id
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
  @IsOptional() @IsInt() contactOnly?: number;
  @IsOptional() @IsInt() sortOrder?: number;
}

// 编辑商品用部分更新：只校验传入的字段（否则改个分类也要传全部字段）
class ProductUpdateDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsInt() category?: number;
  @IsOptional() @IsInt() subCategory?: number;
  @IsOptional() @IsInt() categoryId?: number;
  @IsOptional() @IsString() subtitle?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsArray() mainImages?: string[];
  @IsOptional() @IsInt() basePrice?: number;
  @IsOptional() @IsInt() stock?: number;
  @IsOptional() onSaleAt?: string;
  @IsOptional() @IsInt() minBookHours?: number;
  @IsOptional() @IsInt() specType?: number;
  @IsOptional() specConfig?: any;
  @IsOptional() @IsInt() calorieTotal?: number;
  @IsOptional() @IsInt() caloriePer100g?: number;
  @IsOptional() @IsInt() weightGrams?: number;
  @IsOptional() allergens?: string[];
  @IsOptional() customOptions?: any;
  @IsOptional() @IsInt() contactOnly?: number;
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
  @IsOptional() @IsInt() discountCents?: number;
  @IsOptional() discountRate?: number; // type=5：0.88
  @IsInt() validDays: number;
  @IsOptional() @IsInt() totalQuota?: number;
  @IsOptional() @IsInt() perUserLimit?: number;
  @IsOptional() expiresAt?: string;
}

class IssueCouponDto {
  @IsArray() @IsInt({ each: true }) userIds: number[];
}

class LotteryConfigDto {
  @IsOptional() @IsInt() enabled?: number;
  @IsOptional() @IsInt() drawCostType?: number;
  @IsOptional() @IsInt() drawCostPoints?: number;
  @IsOptional() @IsInt() chancesOnRegister?: number;
  @IsOptional() @IsInt() chancesPerOrder?: number;
}

class LotteryPrizeDto {
  @IsString() name: string;
  @IsInt() type: number; // 0券 1积分
  @IsOptional() @IsString() couponName?: string;
  @IsOptional() @IsInt() couponType?: number;
  @IsOptional() @IsInt() thresholdCents?: number;
  @IsOptional() @IsInt() discountCents?: number;
  @IsOptional() discountRate?: number;
  @IsOptional() @IsInt() validDays?: number;
  @IsOptional() @IsInt() pointsAmount?: number;
  @IsOptional() @IsInt() weight?: number;
  @IsOptional() @IsInt() enabled?: number;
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
  updateProduct(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ProductUpdateDto) {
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
  @Post('coupons/:id/issue')
  issueCoupon(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: IssueCouponDto) {
    this.assertAdmin(u);
    return this.admin.issueCoupon(id, dto.userIds);
  }

  @UseGuards(JwtAuthGuard)
  @Get('lottery/config')
  getLotteryConfig(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.getLotteryConfig();
  }

  @UseGuards(JwtAuthGuard)
  @Patch('lottery/config')
  updateLotteryConfig(@CurrentUser() u: any, @Body() dto: LotteryConfigDto) {
    this.assertAdmin(u);
    return this.admin.updateLotteryConfig(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('lottery/prizes')
  listLotteryPrizes(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.listLotteryPrizes();
  }

  @UseGuards(JwtAuthGuard)
  @Post('lottery/prizes')
  createLotteryPrize(@CurrentUser() u: any, @Body() dto: LotteryPrizeDto) {
    this.assertAdmin(u);
    return this.admin.createLotteryPrize(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('lottery/prizes/:id')
  updateLotteryPrize(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: LotteryPrizeDto) {
    this.assertAdmin(u);
    return this.admin.updateLotteryPrize(id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('lottery/prizes/:id/toggle')
  toggleLotteryPrize(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.toggleLotteryPrize(id);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('lottery/prizes/:id')
  deleteLotteryPrize(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.deleteLotteryPrize(id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('users')
  listUsers(@CurrentUser() u: any, @Query('keyword') keyword?: string, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    this.assertAdmin(u);
    return this.admin.listUsers(keyword, Number(page) || 1, Number(ps) || 20);
  }

  @UseGuards(JwtAuthGuard)
  @Get('users/:id')
  getUserDetail(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.getUserDetail(id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('users/:id/points')
  getUserPoints(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    this.assertAdmin(u);
    return this.admin.getUserPoints(id, Number(page) || 1, Number(ps) || 20);
  }

  @UseGuards(JwtAuthGuard)
  @Get('users/:id/coupons')
  getUserCoupons(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.getUserCoupons(id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('users/:id/orders')
  getUserOrders(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    this.assertAdmin(u);
    return this.admin.getUserOrders(id, Number(page) || 1, Number(ps) || 20);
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
