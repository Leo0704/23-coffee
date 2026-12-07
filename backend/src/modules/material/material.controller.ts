import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { IsArray, IsInt, IsNumber, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { isAdmin } from '../../common/utils/permission';
import { MaterialService } from './material.service';

class MaterialCreateDto {
  @IsString() name: string;
  @IsString() unit: string;
  @IsOptional() @IsNumber() @Min(0) stock?: number;
  @IsOptional() @IsNumber() @Min(0) alertThreshold?: number;
}

class MaterialUpdateDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() unit?: string;
  @IsOptional() @IsNumber() @Min(0) alertThreshold?: number;
  @IsOptional() @IsInt() isActive?: number;
}

class RestockDto {
  @IsOptional() @IsNumber() amount?: number; // 增量（可负，负数=盘亏）
  @IsOptional() @IsNumber() target?: number; // 直接设为目标值
  @IsOptional() @IsString() note?: string;
}

class RecipeItemDto {
  @IsInt() @Min(1) materialId: number;
  @IsNumber() @Min(0.01) @Max(99999) qtyPerUnit: number;
  // 0=所有场景都计（原料）；1=仅外带计（包装）。缺失按 0。
  // 注意：全局 ValidationPipe 开 whitelist，DTO 未声明即被剥掉——漏了它“仅外带”勾选会静默失效
  @IsOptional() @IsInt() scene?: number;
  // 0=所有温度都计（基础量）；1=仅热；2=仅冰。缺失按 0。
  // 同上：whitelist 会剥掉未声明字段，漏了它冰款增量会静默失效
  @IsOptional() @IsInt() temp?: number;
}

class RecipeSaveDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RecipeItemDto)
  items: RecipeItemDto[];
}

@Controller('admin/materials')
@UseGuards(JwtAuthGuard)
export class MaterialController {
  constructor(private material: MaterialService) {}

  private assertAdmin(u: any) {
    if (!isAdmin(u)) throw new BizError(ErrorCode.PERMISSION_DENIED);
  }

  @Get()
  list(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.material.list();
  }

  @Post()
  create(@CurrentUser() u: any, @Body() dto: MaterialCreateDto) {
    this.assertAdmin(u);
    return this.material.create(u.id, dto);
  }

  @Patch(':id')
  update(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: MaterialUpdateDto) {
    this.assertAdmin(u);
    return this.material.update(id, dto);
  }

  @Post(':id/restock')
  restock(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: RestockDto) {
    this.assertAdmin(u);
    return this.material.restock(u.id, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.material.remove(id);
  }

  @Get('logs')
  logs(
    @CurrentUser() u: any,
    @Query('materialId') materialId?: string,
    @Query('page') page = '1',
    @Query('pageSize') ps = '20',
  ) {
    this.assertAdmin(u);
    return this.material.logs(materialId ? Number(materialId) : undefined, Number(page) || 1, Number(ps) || 20);
  }

  @Get('products/:id/recipe')
  getRecipe(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    this.assertAdmin(u);
    return this.material.getProductRecipe(id);
  }

  @Put('products/:id/recipe')
  saveRecipe(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: RecipeSaveDto) {
    this.assertAdmin(u);
    return this.material.saveProductRecipe(id, dto.items);
  }
}
