import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { IsInt, IsOptional, IsString } from 'class-validator';
import { ProductService } from './product.service';
import { IngredientService } from './ingredient.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/user.decorator';

class IngredientDto {
  @IsString() name: string;
  @IsInt() category: number;
  @IsOptional() @IsString() brand?: string;
  @IsOptional() @IsString() description?: string;
}

@Controller()
export class ProductController {
  constructor(private product: ProductService, private ing: IngredientService) {}

  @Public()
  @Get('products')
  search(@Query('q') q?: string, @Query('category') category?: string, @Query('shopId') shopId?: string) {
    return this.product.search(
      q,
      category ? Number(category) || undefined : undefined,
      shopId ? Number(shopId) || undefined : undefined,
    );
  }

  @Public()
  @Get('products/:id')
  detail(@Param('id', ParseIntPipe) id: number) {
    return this.product.detail(id);
  }

  @Public()
  @Get('shops/:id/ingredients')
  listIngredients(@Param('id', ParseIntPipe) id: number) {
    return this.ing.list(id);
  }

  @Public()
  @Get('shops/:id/ingredients/:ingId')
  ingredientDetail(@Param('id', ParseIntPipe) id: number, @Param('ingId', ParseIntPipe) ingId: number) {
    return this.ing.detail(id, ingId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('shops/:id/ingredients')
  addIngredient(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: IngredientDto) {
    return this.ing.add(u.id, id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('shops/:id/ingredients/:ingId')
  updateIngredient(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Param('ingId', ParseIntPipe) ingId: number, @Body() dto: IngredientDto) {
    return this.ing.update(u.id, id, ingId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('shops/:id/ingredients/:ingId')
  delIngredient(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Param('ingId', ParseIntPipe) ingId: number) {
    return this.ing.del(u.id, id, ingId);
  }
}