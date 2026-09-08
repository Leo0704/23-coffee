import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { IsArray, IsInt, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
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
  @IsOptional() longitude?: number;
  @IsOptional() latitude?: number;
  @IsOptional() @IsString() contactPhone?: string;
  @IsOptional() @IsString() wechat?: string; // 来图定制展示给顾客复制的微信号
  @IsOptional() @IsString() pickupStart?: string; // 开门 HH:mm，自取/外卖按此时段排整点
  @IsOptional() @IsString() pickupEnd?: string;   // 打烊 HH:mm
  @IsOptional() pickupSlots?: any;
  @IsOptional() @IsString() cutoffTime?: string; // 已不再用于下单限制
  @IsOptional() deliveryRadiusKm?: number;
  @IsOptional() @IsInt() deliveryFeeWithin1?: number;
  @IsOptional() @IsInt() deliveryFee1to3?: number;
  @IsOptional() @IsInt() deliveryFeeFrom3?: number;
  @IsOptional() @IsInt() minDeliveryAmount?: number;
}

class ProductDto {
  @IsString() name: string;
  @IsOptional() @IsInt() categoryId?: number; // 新分类：小分类 id（商品必挂小分类，能力由小分类决定）
  @IsOptional() @IsString() description?: string;
  @IsArray() mainImages: string[];
  @IsInt() basePrice: number; // 分
  @IsOptional() @IsInt() specType?: number;
  @IsOptional() specConfig?: any;
  @IsOptional() @IsInt() sortOrder?: number;
}

// 编辑商品用部分更新：只校验传入的字段（否则改个分类也要传全部字段）
class ProductUpdateDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsInt() categoryId?: number;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsArray() mainImages?: string[];
  @IsOptional() @IsInt() basePrice?: number;
  @IsOptional() @IsInt() specType?: number;
  @IsOptional() specConfig?: any;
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
  @IsOptional() @IsInt() @Min(0) thresholdCents?: number;
  @IsOptional() @IsInt() @Min(0) discountCents?: number;
  @IsOptional() discountRate?: any; // type=5：0.88（数值/字符串均可；service 统一 Number 后校验 (0,1]，防倒贴折扣）
  @IsOptional() @IsInt() categoryId?: number; // (已弃用，改用 scope)
  @IsOptional() scope?: any; // type=6：可兑换范围 {categoryIds,subCategoryIds,productIds,specs}
  @IsInt() @Min(1) validDays: number;
  @IsOptional() @IsInt() totalQuota?: number;
  @IsOptional() @IsInt() @Min(1) perUserLimit?: number;
  @IsOptional() expiresAt?: string;
  @IsOptional() @IsInt() showInMember?: number; // 1=展示在会员中心「会员玩法」卡
}

class GrantRuleDto {
  @IsOptional() @IsInt() isActive?: number; // 1开 0停
  @IsOptional() @IsInt() rewardType?: number; // 1发券 2送积分
  @IsOptional() @IsInt() couponId?: number;
  @IsOptional() @IsInt() pointsAmount?: number;
  @IsOptional() params?: any; // {stepCents,monthlyCap,daysBefore,validDays,centsPerPoint}
  @IsOptional() @IsString() customTitle?: string; // 玩法卡标题覆盖（留空=系统自动生成）
  @IsOptional() @IsString() customDesc?: string; // 玩法卡描述覆盖
  @IsOptional() @IsInt() sortOrder?: number; // 玩法卡展示顺序
}
class IssueCouponDto {
  @IsArray() @IsInt({ each: true }) userIds: number[];
}

class LotteryConfigDto {
  @IsOptional() @IsInt() @Min(0) @Max(1) enabled?: number;
  @IsOptional() @IsInt() @Min(0) @Max(1) drawCostType?: number; // 0=次数 1=积分
  @IsOptional() @IsInt() @Min(1) drawCostPoints?: number;
  @IsOptional() @IsInt() @Min(0) chancesOnRegister?: number;
  @IsOptional() @IsInt() @Min(0) chancesPerOrder?: number;
}

class LotteryPrizeDto {
  @IsString() name: string;
  @IsInt() type: number; // 0券 1积分
  @IsOptional() @IsString() couponName?: string;
  @IsOptional() @IsInt() couponType?: number;
  @IsOptional() @IsInt() @Min(0) thresholdCents?: number;
  @IsOptional() @IsInt() @Min(0) discountCents?: number;
  @IsOptional() discountRate?: number;
  @IsOptional() @IsInt() @Min(1) validDays?: number;
  @IsOptional() @IsInt() @Min(1) pointsAmount?: number;
  // weight=中奖概率（百分比）：1-100 整数；启用奖品合计 ≤100 由 service 兜底校验
  @IsOptional() @IsInt() @Min(1) @Max(100) weight?: number;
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

// 管理员替到店顾客下单（现金/扫码已收）
class CashOrderItemDto {
  @IsInt() productId: number;
  @IsOptional() @IsString() specName?: string;
  @IsInt() @Min(1) @Max(999) qty: number;
  @IsOptional() customOptions?: any;
}
class CreateCashOrderDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CashOrderItemDto)
  items: CashOrderItemDto[];
  @IsOptional() @IsString() pickupDate?: string;
  @IsInt() deliveryType: number; // 1自提 2配送
  @IsOptional() @IsInt() serveType?: number; // 消费方式：1堂食 2打包 3外卖（不传=按打包）
  @IsOptional() @IsInt() memberUserId?: number; // 会员代点单：挂到该会员名下并触发会员权益（不传=散客挂店主）
  @IsOptional() @IsString() pickupTimeStart?: string;
  @IsOptional() @IsString() pickupTimeEnd?: string;
  @IsOptional() @IsString() notes?: string;
  @IsOptional() @IsInt() holdUnpaid?: number; // 1=挂单：先建单打印，顾客吃完再「确认收款」；不传/0=已收款直接建单
}

// 后台给用户充值余额（金额=分）
class RechargeBalanceDto {
  @IsInt() @Min(1) amount: number;
  @IsOptional() @IsString() note?: string;
}

// 后台手动调整余额（正加负减，非零；原因必填）
class AdjustBalanceDto {
  @IsInt() amount: number; // 分，正数加、负数减
  @IsString() note: string; // 调整原因，必填
}

// 手动新增会员（到店顾客办会员）：昵称必填，手机号可选（绑上即成为会员主身份）
class CreateUserDto {
  @IsString() nickname: string;
  @IsOptional() @IsString() phone?: string; // 完整手机号，用于绑号/尾号检索
  @IsOptional() @IsString() note?: string; // 备注（建号原因/来源）
}

// 充值档位（金额/赠券/张数/排序/开关）
class RechargeTierDto {
  @IsInt() amount: number;
  @IsOptional() @IsInt() couponId?: number;
  @IsOptional() @IsInt() giftCount?: number;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsInt() isActive?: number;
}

// 积分商城条目（商品/规格/所需积分/排序/开关）
class RedeemItemDto {
  @IsInt() productId: number;
  @IsOptional() @IsString() specName?: string;
  @IsInt() pointsCost: number;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsInt() isActive?: number;
}

@Controller('admin')
export class AdminController {
  constructor(private admin: AdminService) {}

  @Public()
  @Post('auth/login')
  login(@Req() req: any, @Body() dto: AdminLoginDto) {
    // 带来源 IP 做失败计数（IP+账号双维度），见 admin.service.login
    return this.admin.login(dto.username, dto.password, req.ip || '');
  }

  @UseGuards(JwtAuthGuard)
  @Get('dashboard')
  dashboard(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.dashboard();
  }

  @UseGuards(JwtAuthGuard)
  @Get('ledger')
  ledger(@CurrentUser() u: any, @Query('range') range?: string) {
    this.assertAdmin(u);
    return this.admin.ledger(range);
  }

  @UseGuards(JwtAuthGuard)
  @Get('alerts')
  alerts(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.unfinishedPreorders();
  }

  @UseGuards(JwtAuthGuard)
  @Get('stats/products')
  statsProducts(@CurrentUser() u: any, @Query('range') range?: string) {
    this.assertAdmin(u);
    return this.admin.statsProducts(range);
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
  @Post('orders/cash')
  createCashOrder(@CurrentUser() u: any, @Body() dto: CreateCashOrderDto) {
    this.assertAdmin(u);
    return this.admin.createCashOrder(u.id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('orders/:id/collect')
  confirmCashCollect(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.confirmCashCollect(u.id, id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('orders/:id/balance-void')
  voidBalanceOrder(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.voidBalanceOrder(u.id, id);
  }

  // 线下人工退款登记：店主已线下把钱退给顾客，系统记账（纯人工退，不做任何线上退款）。
  // body: { refType: 'order'|'group', refId, amount(分,=应收全额), note? }
  @UseGuards(JwtAuthGuard)
  @Post('refunds')
  registerRefund(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.admin.registerManualRefund(u.id, dto);
  }

  // 退款登记台账（核算用）：倒序 + 合计
  @UseGuards(JwtAuthGuard)
  @Get('refunds')
  listRefunds(@CurrentUser() u: any, @Query('page') page = '1', @Query('pageSize') ps = '50') {
    this.assertAdmin(u);
    return this.admin.listManualRefunds(Number(page) || 1, Number(ps) || 50);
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

  // 只切「展示在会员玩法」开关：专用端点避免前端 PATCH 全量字段造成并发覆盖
  @UseGuards(JwtAuthGuard)
  @Post('coupons/:id/show-member')
  toggleShowInMember(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.toggleShowInMember(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('coupons/:id/toggle')
  toggleCoupon(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.toggleCoupon(id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('grant-rules')
  listGrantRules(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.listGrantRules();
  }

  @UseGuards(JwtAuthGuard)
  @Patch('grant-rules/:scene')
  updateGrantRule(@CurrentUser() u: any, @Param('scene') scene: string, @Body() dto: GrantRuleDto) {
    this.assertAdmin(u);
    return this.admin.updateGrantRule(scene, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('coupons/:id')
  deleteCoupon(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.deleteCoupon(id);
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
  @Post('users')
  createUser(@CurrentUser() u: any, @Body() dto: CreateUserDto) {
    this.assertAdmin(u);
    return this.admin.createUser(u.id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('recharge-tiers')
  listRechargeTiers(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.listRechargeTiers();
  }
  @UseGuards(JwtAuthGuard)
  @Post('recharge-tiers')
  createRechargeTier(@CurrentUser() u: any, @Body() dto: RechargeTierDto) {
    this.assertAdmin(u);
    return this.admin.saveRechargeTier(u.id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('recharge-tiers/:id')
  updateRechargeTier(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: RechargeTierDto) {
    this.assertAdmin(u);
    return this.admin.saveRechargeTier(u.id, { ...dto, id });
  }

  @UseGuards(JwtAuthGuard)
  @Post('recharge-tiers/:id/toggle')
  toggleRechargeTier(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.toggleRechargeTier(id);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('recharge-tiers/:id')
  deleteRechargeTier(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.deleteRechargeTier(id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('redeem-items')
  listRedeemItems(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.admin.listRedeemItems();
  }

  @UseGuards(JwtAuthGuard)
  @Post('redeem-items')
  createRedeemItem(@CurrentUser() u: any, @Body() dto: RedeemItemDto) {
    this.assertAdmin(u);
    return this.admin.saveRedeemItem(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('redeem-items/:id')
  updateRedeemItem(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: RedeemItemDto) {
    this.assertAdmin(u);
    return this.admin.saveRedeemItem({ ...dto, id });
  }

  @UseGuards(JwtAuthGuard)
  @Post('redeem-items/:id/toggle')
  toggleRedeemItem(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.toggleRedeemItem(id);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('redeem-items/:id')
  deleteRedeemItem(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.deleteRedeemItem(id);
  }

  // 兑换记录（redeem 单订单列表）
  @UseGuards(JwtAuthGuard)
  @Get('redeem-orders')
  listRedeemOrders(@CurrentUser() u: any, @Query('status') status?: string, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    this.assertAdmin(u);
    return this.admin.listRedeemOrders(status ? Number(status) : undefined, Number(page) || 1, Number(ps) || 20);
  }

  @UseGuards(JwtAuthGuard)
  @Post('redeem-orders/:id/void')
  voidRedeemOrder(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.voidRedeemOrder(u.id, id);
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
  @Post('users/:id/balance/recharge')
  rechargeBalance(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: RechargeBalanceDto) {
    this.assertAdmin(u);
    return this.admin.rechargeBalance(u.id, id, dto.amount, dto.note);
  }

  @UseGuards(JwtAuthGuard)
  @Post('users/:id/balance/adjust')
  adjustBalance(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: AdjustBalanceDto) {
    this.assertAdmin(u);
    return this.admin.adjustBalance(u.id, id, dto.amount, dto.note);
  }

  @UseGuards(JwtAuthGuard)
  @Get('users/:id/balance-logs')
  getUserBalanceLogs(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    this.assertAdmin(u);
    return this.admin.getUserBalanceLogs(id, Number(page) || 1, Number(ps) || 20);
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
