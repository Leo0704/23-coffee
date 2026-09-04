import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { IsOptional, IsString } from 'class-validator';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/user.decorator';

class WxLoginDto {
  @IsString() code: string;
  @IsOptional() @IsString() invitationCode?: string;
}

@Controller('auth')
export class AuthController {
  constructor(private auth: AuthService) {}

  @Public()
  @Post('wx-login')
  async wxLogin(@Body() dto: WxLoginDto) {
    return this.auth.wxLogin(dto.code, dto.invitationCode);
  }

  @UseGuards(JwtAuthGuard)
  @Post('logout')
  async logout(@CurrentUser() user: any) {
    return this.auth.logout(user.id, user.scope);
  }
}