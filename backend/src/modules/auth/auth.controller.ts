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

  // 开发调试登录：仅非生产可用（后端已拦生产），供本地无微信 Secret 时进登录态预览
  @Public()
  @Post('dev-login')
  async devLogin() {
    return this.auth.devLogin();
  }

  @UseGuards(JwtAuthGuard)
  @Post('logout')
  async logout(@CurrentUser() user: any) {
    return this.auth.logout(user.id, user.scope);
  }
}