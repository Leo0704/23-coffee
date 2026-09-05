import { Controller, Get, Param, ParseIntPipe } from '@nestjs/common';
import { ProductService } from './product.service';
import { Public } from '../../common/decorators/public.decorator';

@Controller()
export class ProductController {
  constructor(private product: ProductService) {}

  @Public()
  @Get('products/:id')
  detail(@Param('id', ParseIntPipe) id: number) {
    return this.product.detail(id);
  }
}
