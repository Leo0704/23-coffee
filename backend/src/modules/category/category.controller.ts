import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { IsInt, IsOptional, IsString } from 'class-validator';
import { CategoryService } from './category.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { Errors, isAdmin } from '../../common/utils/business';

class CategoryDto {
  @IsString() name: string;
  @IsOptional() @IsInt() parentId?: number;
  @IsOptional() @IsInt() sortOrder?: number;
}

class CategoryUpdateDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsInt() isActive?: number;
  @IsOptional() card?: any; // 展示卡 { title, desc, priceCents, image, showPhone, showWechat }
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
    if (!isAdmin(u)) throw Errors.noPermission();
    return this.categories.tree(true);
  }

  @UseGuards(JwtAuthGuard)
  @Post()
  create(@CurrentUser() u: any, @Body() dto: CategoryDto) {
    if (!isAdmin(u)) throw Errors.noPermission();
    return this.categories.create(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  update(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: CategoryUpdateDto) {
    if (!isAdmin(u)) throw Errors.noPermission();
    return this.categories.update(id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  remove(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    if (!isAdmin(u)) throw Errors.noPermission();
    return this.categories.remove(id);
  }
}
