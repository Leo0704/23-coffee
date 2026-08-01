import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { IsInt, IsOptional, IsString } from 'class-validator';
import { UserService } from './user.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';

class UpdateMeDto {
  @IsOptional() @IsString() nickname?: string;
  @IsOptional() @IsString() avatar?: string;
  @IsOptional() @IsInt() gender?: number;
}

class PhoneDto {
  @IsString() encryptedData: string;
  @IsString() iv: string;
  @IsString() code: string;
}

class AddressDto {
  @IsString() receiver: string;
  @IsString() phone: string;
  @IsString() province: string;
  @IsString() city: string;
  @IsString() district: string;
  @IsString() detail: string;
  @IsOptional() @IsString() tag?: string;
  @IsOptional() longitude?: number;
  @IsOptional() latitude?: number;
  @IsOptional() isDefault?: number;
}

@Controller('users')
@UseGuards(JwtAuthGuard)
export class UserController {
  constructor(private user: UserService) {}

  @Get('me')
  me(@CurrentUser() u: any) {
    return this.user.getMe(u.id);
  }

  @Patch('me')
  updateMe(@CurrentUser() u: any, @Body() dto: UpdateMeDto) {
    return this.user.updateMe(u.id, dto);
  }

  @Post('me/phone')
  savePhone(@CurrentUser() u: any, @Body() dto: PhoneDto) {
    return this.user.savePhone(u.id, dto);
  }

  @Get('me/coupons')
  listCoupons(@CurrentUser() u: any) {
    return this.user.listCoupons(u.id);
  }

  @Get('me/lottery')
  getLottery(@CurrentUser() u: any) {
    return this.user.getLottery(u.id);
  }

  @Post('me/lottery/draw')
  drawLottery(@CurrentUser() u: any) {
    return this.user.drawLottery(u.id);
  }

  @Get('me/addresses')
  listAddresses(@CurrentUser() u: any) {
    return this.user.listAddresses(u.id);
  }

  @Post('me/addresses')
  addAddress(@CurrentUser() u: any, @Body() dto: AddressDto) {
    return this.user.addAddress(u.id, dto);
  }

  @Patch('me/addresses/:id')
  updateAddress(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number, @Body() dto: AddressDto) {
    return this.user.updateAddress(u.id, id, dto);
  }

  @Delete('me/addresses/:id')
  delAddress(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.user.delAddress(u.id, id);
  }
}