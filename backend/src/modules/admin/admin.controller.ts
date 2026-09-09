import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { IsArray, IsInt, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { AdminService } from './admin.service';
import { AdminMembershipService } from './admin-membership.service';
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
  @IsOptional() @IsInt() holdUnpaid?: number; // 1=挂单：先建单打印，顾客吃完再「确认收款」；不传/0=已收款直接建单
}

class CreateUserDto {
  @IsString() nickname: string;
  @IsOptional() @IsString() phone?: string; // 完整手机号，用于绑号/尾号检索
  @IsOptional() @IsString() note?: string; // 备注（建号原因/来源）
}

@Controller('admin')
export class AdminController {
  constructor(
    private admin: AdminService,
    private membershipAdmin: AdminMembershipService,
  ) {}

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
  @Post('notifications')
  pushNotification(@CurrentUser() u: any, @Body() dto: NotifyDto) {
    this.assertAdmin(u);
    return this.admin.pushNotification(dto);
  }


  // ── 会员引擎 ──────────────────────────────

  @UseGuards(JwtAuthGuard)
  @Get('membership/members')
  listMembers(
    @CurrentUser() u: any,
    @Query('keyword') keyword?: string,
    @Query('levelId') levelId?: string,
    @Query('sort') sort?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    this.assertAdmin(u);
    return this.membershipAdmin.listMembers({
      keyword, sort,
      levelId: levelId ? Number(levelId) : undefined,
      page: Number(page) || 1,
      pageSize: Number(pageSize) || 20,
    });
  }

  @UseGuards(JwtAuthGuard)
  @Get('membership/members/:id')
  memberDetail(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membershipAdmin.memberDetail(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('membership/members/:id/points')
  adjustPoints(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.adjustPoints(u.id, { userId: id, change: Number(dto.change), note: dto.note });
  }

  @UseGuards(JwtAuthGuard)
  @Post('membership/coupons/grant')
  grantCoupon(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.grantCoupon(u.id, { userIds: dto.userIds, templateId: Number(dto.templateId) });
  }

  @UseGuards(JwtAuthGuard)
  @Post('membership/members/:id/tag')
  setTag(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.setTag(u.id, { userId: id, tagId: Number(dto.tagId), action: dto.action === 'remove' ? 'remove' : 'add' });
  }

  @UseGuards(JwtAuthGuard)
  @Get('membership/tags')
  listTags(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.listTags();
  }

  @UseGuards(JwtAuthGuard)
  @Post('membership/tags')
  createTag(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.createTag({ name: dto.name, color: dto.color });
  }

  @UseGuards(JwtAuthGuard)
  @Get('membership/levels')
  listLevels(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.listLevels();
  }

  @UseGuards(JwtAuthGuard)
  @Post('membership/levels')
  upsertLevel(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.upsertLevel(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('membership/coupon-templates')
  listCouponTemplates(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.listCouponTemplates();
  }

  @UseGuards(JwtAuthGuard)
  @Post('membership/coupon-templates')
  upsertCouponTemplate(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.upsertCouponTemplate(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('membership/rules')
  listRules(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.listRules();
  }

  @UseGuards(JwtAuthGuard)
  @Post('membership/rules')
  upsertRule(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.upsertRule(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('membership/rules/:id/simulate')
  simulateRule(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.membershipAdmin.simulateRule(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('membership/rules/:id/toggle')
  toggleRule(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.toggleRule(id, Number(dto.status));
  }

  @UseGuards(JwtAuthGuard)
  @Get('membership/rules/:id/logs')
  ruleLogs(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Query('page') page?: string, @Query('pageSize') pageSize?: string) {
    this.assertAdmin(u);
    return this.membershipAdmin.ruleLogs(id, Number(page) || 1, Math.min(50, Number(pageSize) || 20));
  }

  @UseGuards(JwtAuthGuard)
  @Get('membership/dashboard')
  membershipDashboard(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.membershipAdmin.dashboard();
  }

  private assertAdmin(u: any) {
    if (!isAdmin(u)) throw Errors.noPermission();
  }
}
