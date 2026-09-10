import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { IsInt, IsOptional, IsString } from 'class-validator';
import { UserService } from './user.service';
import { MembershipService } from '../membership/membership.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';

class UpdateMeDto {
  @IsOptional() @IsString() nickname?: string;
  @IsOptional() @IsString() avatar?: string;
  @IsOptional() @IsInt() gender?: number;
}

class PhoneDto {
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

class BirthdayDto {
  @IsString() birthday: string;
}

@Controller('users')
@UseGuards(JwtAuthGuard)
export class UserController {
  constructor(private user: UserService, private membership: MembershipService) {}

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

  @Get('me/member')
  memberSummary(@CurrentUser() u: any) {
    return this.membership.getSummary(u.id);
  }

  @Get('me/lottery')
  lottery(@CurrentUser() u: any) {
    return this.membership.getLottery(u.id);
  }

  @Post('me/lottery/draw')
  draw(@CurrentUser() u: any) {
    return this.membership.drawLottery(u.id);
  }

  @Get('me/points')
  pointLogs(@CurrentUser() u: any, @Query('page') page = '1', @Query('pageSize') pageSize = '20') {
    return this.membership.listPointLogs(u.id, Number(page) || 1, Number(pageSize) || 20);
  }

  @Post('me/birthday')
  setBirthday(@CurrentUser() u: any, @Body() dto: BirthdayDto) {
    return this.membership.setBirthday(u.id, dto.birthday);
  }

  @Get('me/coupons')
  listCoupons(@CurrentUser() u: any) {
    return this.membership.listCoupons(u.id);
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