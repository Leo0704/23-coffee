import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { IsArray, IsInt, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { AdminService } from './admin.service';
import { MembershipAdminService } from '../membership/membership.admin.service';
import { MembershipService } from '../membership/membership.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { isAdmin } from '../../common/utils/permission';
import { DineCodeService } from '../shop/dine-code.service';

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
  @IsOptional() deliveryRadiusKm?: number;
  @IsOptional() @IsInt() deliveryFeeWithin1?: number;
  @IsOptional() @IsInt() deliveryFee1to3?: number;
  @IsOptional() @IsInt() deliveryFeeFrom3?: number;
  @IsOptional() @IsInt() minDeliveryAmount?: number;
  @IsOptional() @IsInt() tableCount?: number; // 堂食桌数：0=不启用桌码；>0 时后台可生成 1~N 号桌码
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
  @IsOptional() @IsInt() customerId?: number; // 顾客代点单：现金单挂到该顾客名下（不传=散客挂店主）
  @IsOptional() @IsString() pickupTimeStart?: string;
  @IsOptional() @IsString() pickupTimeEnd?: string;
  @IsOptional() @IsString() notes?: string;
  // 堂食桌号：收银台代客开单时直接选桌，不必再手打进备注（备注里的“3号桌”订单列表看不见）。
  // 上限与桌数/小程序码 scene 同一上限（999），与小程序下单 DTO 保持一致。
  @IsOptional() @IsInt() @Min(1) @Max(999) tableNo?: number;
  @IsOptional() @IsInt() holdUnpaid?: number; // 1=挂单：先建单打印，顾客吃完再「确认收款」；不传/0=已收款直接建单
}

class CreateUserDto {
  @IsString() nickname: string;
  @IsOptional() @IsString() phone?: string; // 完整手机号，用于绑号/尾号检索
  @IsOptional() @IsString() note?: string; // 备注（建号原因/来源）
}

class GenerateDineCodesDto {
  @IsOptional() @IsInt() tableNo?: number; // 不传 = 批量补齐缺失的桌码
  @IsOptional() @IsInt() force?: number;   // 1 = 连已生成的也重新生成（换过小程序页面/换码时用）
}

@Controller('admin')
export class AdminController {
  constructor(private admin: AdminService, private membership: MembershipAdminService, private member: MembershipService, private dineCode: DineCodeService) {}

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
  @Delete('products/:id')
  deleteProduct(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.deleteProduct(u.id, id);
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

  // 撤销余额支付单：余额秒退回用户卡包（不碰现金台账），并回补库存/回滚会员权益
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
  @Get('users/:id')
  getUserDetail(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.getUserDetail(id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('users/:id/orders')
  getUserOrders(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    this.assertAdmin(u);
    return this.admin.getUserOrders(id, Number(page) || 1, Number(ps) || 20);
  }

  @UseGuards(JwtAuthGuard)
  @Get('users/:id/points')
  getUserPoints(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    this.assertAdmin(u);
    return this.member.listPointLogs(id, Number(page) || 1, Number(ps) || 20);
  }

  @UseGuards(JwtAuthGuard)
  @Get('users/:id/balance-logs')
  getUserBalanceLogs(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    this.assertAdmin(u);
    return this.member.listBalanceLogs(id, Number(page) || 1, Number(ps) || 20);
  }

  @UseGuards(JwtAuthGuard)
  @Get('users/:id/coupons')
  getUserCoupons(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.member.listCoupons(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('users/:id/balance/recharge')
  rechargeBalance(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.rechargeBalance(u.id, id, dto.amount, dto.note);
  }

  @UseGuards(JwtAuthGuard)
  @Post('users/:id/balance/adjust')
  adjustBalance(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.adjustBalance(u.id, id, dto.amount, dto.note);
  }

  @UseGuards(JwtAuthGuard)
  @Post('notifications')
  pushNotification(@CurrentUser() u: any, @Body() dto: NotifyDto) {
    this.assertAdmin(u);
    return this.admin.pushNotification(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('coupons')
  listCoupons(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membership.listCoupons();
  }

  @UseGuards(JwtAuthGuard)
  @Post('coupons')
  createCoupon(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.createCoupon(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('coupons/:id')
  updateCoupon(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.updateCoupon(id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('coupons/:id/toggle')
  toggleCoupon(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membership.toggleCoupon(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('coupons/:id/show-member')
  toggleShowInMember(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membership.toggleShowInMember(id);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('coupons/:id')
  deleteCoupon(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membership.deleteCoupon(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('coupons/:id/issue')
  issueCoupon(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.issueCoupon(id, dto?.userIds || []);
  }

  @UseGuards(JwtAuthGuard)
  @Get('grant-rules')
  listGrantRules(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membership.listGrantRules();
  }

  @UseGuards(JwtAuthGuard)
  @Patch('grant-rules/:scene')
  updateGrantRule(@CurrentUser() u: any, @Param('scene') scene: string, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.updateGrantRule(scene, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('lottery/config')
  getLotteryConfig(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membership.getLotteryConfig();
  }

  @UseGuards(JwtAuthGuard)
  @Patch('lottery/config')
  updateLotteryConfig(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.updateLotteryConfig(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('lottery/prizes')
  listLotteryPrizes(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membership.listLotteryPrizes();
  }

  @UseGuards(JwtAuthGuard)
  @Post('lottery/prizes')
  createLotteryPrize(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.createLotteryPrize(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('lottery/prizes/:id')
  updateLotteryPrize(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.updateLotteryPrize(id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('lottery/prizes/:id/toggle')
  toggleLotteryPrize(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membership.toggleLotteryPrize(id);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('lottery/prizes/:id')
  deleteLotteryPrize(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membership.deleteLotteryPrize(id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('recharge-tiers')
  listRechargeTiers(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membership.listRechargeTiers();
  }

  @UseGuards(JwtAuthGuard)
  @Post('recharge-tiers')
  createRechargeTier(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.saveRechargeTier(u.id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('recharge-tiers/:id')
  updateRechargeTier(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.saveRechargeTier(u.id, { ...dto, id });
  }

  @UseGuards(JwtAuthGuard)
  @Post('recharge-tiers/:id/toggle')
  toggleRechargeTier(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membership.toggleRechargeTier(id);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('recharge-tiers/:id')
  deleteRechargeTier(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membership.deleteRechargeTier(id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('redeem-items')
  listRedeemItems(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membership.listRedeemItems();
  }

  @UseGuards(JwtAuthGuard)
  @Post('redeem-items')
  createRedeemItem(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.saveRedeemItem(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('redeem-items/:id')
  updateRedeemItem(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.saveRedeemItem({ ...dto, id });
  }

  @UseGuards(JwtAuthGuard)
  @Post('redeem-items/:id/toggle')
  toggleRedeemItem(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membership.toggleRedeemItem(id);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('redeem-items/:id')
  deleteRedeemItem(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membership.deleteRedeemItem(id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('redeem-orders')
  listRedeemOrders(@CurrentUser() u: any, @Query('status') status?: string, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    this.assertAdmin(u);
    return this.membership.listRedeemOrders(status ? Number(status) : undefined, Number(page) || 1, Number(ps) || 20);
  }

  @UseGuards(JwtAuthGuard)
  @Post('redeem-orders/:id/void')
  voidRedeemOrder(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membership.voidRedeemOrder(u.id, id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('dine-codes')
  async listDineCodes(@CurrentUser() u: any) {
    this.assertAdmin(u);
    const shop = await this.admin.getShop();
    return this.dineCode.list(shop.id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('dine-codes/generate')
  async generateDineCodes(@CurrentUser() u: any, @Body() dto: GenerateDineCodesDto) {
    this.assertAdmin(u);
    const shop = await this.admin.getShop();
    // tableNo 不传 = 批量补齐（只生成缺失的）；force=1 才连已有一起重做
    if (dto.tableNo === undefined) return this.dineCode.generateAll(shop.id, dto.force === 1);
    return this.dineCode.generate(shop.id, dto.tableNo);
  }

  private assertAdmin(u: any) {
    if (!isAdmin(u)) throw new BizError(ErrorCode.PERMISSION_DENIED);
  }
}
