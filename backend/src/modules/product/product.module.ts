import { Module } from '@nestjs/common';
import { ProductController } from './product.controller';
import { ProductService } from './product.service';
import { IngredientService } from './ingredient.service';

@Module({
  controllers: [ProductController],
  providers: [ProductService, IngredientService],
  exports: [ProductService, IngredientService],
})
export class ProductModule {}