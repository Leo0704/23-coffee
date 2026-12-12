import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { AdminService } from './admin.service';
import { AdminOpsService } from './admin-ops.service';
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
  // 1营业 2休息 3关闭：休息/关闭时顾客端下单会被拒绝（后台仍可进店设置，不会把店主锁在门外）
  @IsOptional() @IsInt() @Min(1) @Max(3) status?: number;
  @IsOptional() @IsString() address?: string;
  @IsOptional() longitude?: number;
  @IsOptional() latitude?: number;
  @IsOptional() @IsString() contactPhone?: string;
  @IsOptional() @IsString() wechat?: string; // 来图定制展示给顾客复制的微信号
  @IsOptional() @IsString() pickupStart?: string; // 开门 HH:mm，自取/外卖按此时段排整点
  @IsOptional() @IsString() pickupEnd?: string;   // 打烊 HH:mm
  @IsOptional() pickupSlots?: any;
  @IsOptional() deliveryRadiusKm?: number;
  // 配送费/起送金额：金额类下限 0——负数录入会让订单实付被冲抵甚至为负（店主笔误防护，非顾客攻击面）
  @IsOptional() @IsInt() @Min(0) deliveryFeeWithin1?: number;
  @IsOptional() @IsInt() @Min(0) deliveryFee1to3?: number;
  @IsOptional() @IsInt() @Min(0) deliveryFeeFrom3?: number;
  @IsOptional() @IsInt() @Min(0) minDeliveryAmount?: number;
  @IsOptional() @IsInt() @Min(0) tableCount?: number; // 堂食桌数：0=不启用桌码；>0 时后台可生成 1~N 号桌码
  @IsOptional() @IsString() weekdayCutoff?: string; // 星期甜品预约截止 HH:mm（取货日前一天此时前须下单）；空=18:00
  // —— 饮品选项（全店统一）
  @IsOptional() @IsInt() @Min(0) largeCupExtra?: number; // 大杯加价（分），0=不卖大杯
  @IsOptional() @IsString() bean1Name?: string; // 豆子①名字
  @IsOptional() @IsInt() @Min(0) bean1Extra?: number; // 豆子①加价（分）
  @IsOptional() @IsString() bean2Name?: string; // 豆子②名字
  @IsOptional() @IsInt() @Min(0) bean2Extra?: number; // 豆子②加价（分）
}

class ProductDto {
  @IsString() name: string;
  @IsOptional() @IsInt() categoryId?: number; // 新分类：小分类 id（商品必挂小分类，能力由小分类决定）
  @IsOptional() @IsString() description?: string;
  @IsArray() mainImages: string[];
  @IsInt() @Min(1) basePrice: number; // 分：0 元商品禁止建出来（负价/零价会冲抵整单）
  @IsOptional() @IsInt() specType?: number;
  @IsOptional() specConfig?: any;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsInt() freeCupEligible?: number; // 1=会员可免一杯（商品管理里打标签）
  @IsOptional() @IsInt() @Min(0) @Max(1) isRecommend?: number; // 1=今日推荐（小程序点单页「今日推荐」分类 + 首页今日推荐）
  // —— 商品级卖法（权威值；分类能力仅作没传时的新建预填模板）
  @IsOptional() @IsInt() drink?: number; // 1=饮品（落库 sugarIce 列）
  @IsOptional() @IsInt() @Min(1) @Max(2) stockMode?: number; // 1=现做不限量 2=记库存
  @IsOptional() @IsInt() @Min(0) dailyQuota?: number; // 记库存每日定额（件）
  @IsOptional() @IsInt() preorder?: number; // 1=需提前预约
  @IsOptional() @IsInt() contactOnly?: number; // 1=仅联系定制
  // —— 商品级饮品选项（只有饮品才生效，后端会归一）
  @IsOptional() @IsInt() tempOption?: number; // 0=不分 1=只有冰 2=冰热都有 3=只有热
  @IsOptional() @IsInt() cupSize?: number; // 1=可选 标准杯/大杯
  @IsOptional() @IsInt() beanOption?: number; // 1=可选两种豆
}

// 编辑商品用部分更新：只校验传入的字段（否则改个分类也要传全部字段）
class ProductUpdateDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsInt() categoryId?: number;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsArray() mainImages?: string[];
  @IsOptional() @IsInt() @Min(1) basePrice?: number;
  @IsOptional() @IsInt() specType?: number;
  @IsOptional() specConfig?: any;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsInt() freeCupEligible?: number;
  @IsOptional() @IsInt() @Min(0) @Max(1) isRecommend?: number;
  @IsOptional() @IsInt() drink?: number;
  @IsOptional() @IsInt() @Min(1) @Max(2) stockMode?: number;
  @IsOptional() @IsInt() @Min(0) dailyQuota?: number;
  @IsOptional() @IsInt() preorder?: number;
  @IsOptional() @IsInt() contactOnly?: number;
  @IsOptional() @IsInt() tempOption?: number;
  @IsOptional() @IsInt() cupSize?: number;
  @IsOptional() @IsInt() beanOption?: number;
}

class ChangeStatusDto {
  @IsInt() status: number;
  @IsOptional() @IsString() note?: string;
}

class CancelOrderDto {
  @IsOptional() @IsString() reason?: string;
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
  // 冰热：收银台代客下单也得记（落订单项供制单看）；豆子影响单价
  @IsOptional() @IsInt() @Min(0) @Max(2) temp?: number;
  @IsOptional() @IsInt() @Min(0) @Max(2) bean?: number;
}
class CreateCashOrderDto {
  @IsArray()
  @ArrayMaxSize(100)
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
  constructor(private admin: AdminService, private membership: MembershipAdminService, private member: MembershipService, private dineCode: DineCodeService, private ops: AdminOpsService) {}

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
  @Get('preorders')
  preorderSummary(@CurrentUser() u: any, @Query('date') date?: string) {
    this.assertAdmin(u);
    return this.admin.preorderSummary(date);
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
    @Query('keyword') keyword?: string,
    @Query('page') page = '1',
    @Query('pageSize') ps = '20',
  ) {
    this.assertAdmin(u);
    return this.admin.listOrders(status, keyword, Number(page), Number(ps));
  }

  @UseGuards(JwtAuthGuard)
  @Post('orders/cash')
  createCashOrder(@CurrentUser() u: any, @Body() dto: CreateCashOrderDto) {
    this.assertAdmin(u);
    return this.admin.createCashOrder(u.id, dto);
  }

  // 收银台试算：收款前先问后端「实际应收多少」（与建单同一套解析/会员口径）。
  // 路径是静态 words，不会与 orders/:id/xxx 冲突（段数不同，且无 POST orders/:id 路由）。
  @UseGuards(JwtAuthGuard)
  @Post('orders/preview')
  previewCashOrder(@CurrentUser() u: any, @Body() dto: CreateCashOrderDto) {
    this.assertAdmin(u);
    return this.ops.previewCashOrder(u.id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('orders/:id/collect')
  confirmCashCollect(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.admin.confirmCashCollect(u.id, id);
  }

  // 后台取消待付款单（含收银台挂单）；组合子单自动整组取消。已付款单不走这里（无退款通道）。
  @UseGuards(JwtAuthGuard)
  @Post('orders/:id/cancel')
  cancelOrder(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: CancelOrderDto) {
    this.assertAdmin(u);
    return this.admin.cancelOrder(u.id, id, dto.reason);
  }

  // 余额撤销/退款能力已整体下线：不提供 balance-void 接口（小店不做退款）。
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
  @Get('users/:id/balance-logs')
  getUserBalanceLogs(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    this.assertAdmin(u);
    return this.member.listBalanceLogs(id, Number(page) || 1, Number(ps) || 20);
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
  @Get('member/config')
  getMemberConfig(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membership.getMemberConfig();
  }

  @UseGuards(JwtAuthGuard)
  @Patch('member/config')
  updateMemberConfig(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membership.updateMemberConfig(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('member/:id/free-cup')
  grantFreeCup(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    this.assertAdmin(u);
    return this.member.adminGrantFreeCup(id, String(dto?.remark || '后台补发免费杯'), Number(u.id));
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
  @Get('lottery/budget')
  getLotteryBudget(@CurrentUser() u: any, @Query('month') month: string) {
    this.assertAdmin(u);
    return this.membership.getLotteryBudget(month);
  }

  @UseGuards(JwtAuthGuard)
  @Get('lottery/gifts')
  listLotteryGifts(
    @CurrentUser() u: any,
    @Query('status') status?: string,
    @Query('page') page = '1',
    @Query('pageSize') ps = '20',
  ) {
    this.assertAdmin(u);
    return this.membership.listLotteryGifts(status, Number(page) || 1, Number(ps) || 20);
  }

  @UseGuards(JwtAuthGuard)
  @Post('lottery/gifts/:id/claim')
  claimLotteryGift(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membership.claimLotteryGift(id, u.id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('lottery/box/reset')
  resetLotteryBox(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membership.resetLotteryBox();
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

  // —— 充值档位（会员充值页的档位 list）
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
