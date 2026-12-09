import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { IsInt, IsOptional, IsString } from 'class-validator';
import { CategoryService } from './category.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { isAdmin } from '../../common/utils/permission';

class CategoryDto {
  @IsString() name: string;
  @IsOptional() @IsInt() parentId?: number;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsInt() weekday?: number; // 甜品小分类：0=周日..6=周六；null/不传=不限（普通）
  // 以下为新建商品预填模板（不实时作用于存量商品，存量卖法在商品页改）
  @IsOptional() @IsInt() sugarIce?: number; // 模板-饮品 1=开
  @IsOptional() @IsInt() contactOnly?: number; // 模板-仅联系(来图定制) 1=开
  @IsOptional() @IsInt() preorder?: number; // 模板-预约制 1=开
  @IsOptional() @IsInt() madeNow?: number; // 模板-现做 1=开
  @IsOptional() @IsInt() memberOffEligible?: number; // 1=该大分类参与会员每杯立减（默认），0=不参与
}

class CategoryUpdateDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsInt() isActive?: number;
  @IsOptional() @IsInt() weekday?: number | null; // 显式设/清空星期
  @IsOptional() @IsInt() sugarIce?: number;
  @IsOptional() @IsInt() contactOnly?: number;
  @IsOptional() @IsInt() preorder?: number;
  @IsOptional() @IsInt() madeNow?: number;
  @IsOptional() @IsInt() memberOffEligible?: number;
}

@Controller('categories')
export class CategoryController {
  constructor(private categories: CategoryService) {}

  // 顾客端分类树（只含启用）
  @Public()
  @Get()
  tree() {
    return this.categories.tree(false);
  }

  // 管理端分类树（含停用）
  @UseGuards(JwtAuthGuard)
  @Get('admin')
  treeAdmin(@CurrentUser() u: any) {
    if (!isAdmin(u)) throw new BizError(ErrorCode.PERMISSION_DENIED);
    return this.categories.tree(true);
  }

  @UseGuards(JwtAuthGuard)
  @Post()
  create(@CurrentUser() u: any, @Body() dto: CategoryDto) {
    if (!isAdmin(u)) throw new BizError(ErrorCode.PERMISSION_DENIED);
    return this.categories.create(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  update(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: CategoryUpdateDto) {
    if (!isAdmin(u)) throw new BizError(ErrorCode.PERMISSION_DENIED);
    return this.categories.update(id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  remove(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    if (!isAdmin(u)) throw new BizError(ErrorCode.PERMISSION_DENIED);
    return this.categories.remove(id);
  }
}
