import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { IsInt, IsOptional } from 'class-validator';
import { DeliveryService } from './delivery.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';

class CalcDto {
  @IsInt() shopId: number;
  @IsOptional() @IsInt() addressId?: number;
  @IsOptional() longitude?: number;
  @IsOptional() latitude?: number;
}

@Controller('delivery')
export class DeliveryController {
  constructor(private delivery: DeliveryService) {}

  @UseGuards(JwtAuthGuard)
  @Post('calculate')
  calc(@CurrentUser() u: any, @Body() dto: CalcDto) {
    return this.delivery.calc(dto);
  }
}