import { Body, Controller, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { isAdmin } from '../../common/utils/permission';
import { verifyToken } from '../../common/utils/jwt';
import { MarketingService } from './marketing.service';

@Controller()
export class MarketingController {
  constructor(private marketing: MarketingService) {}

  private assertAdmin(u: any) {
    if (!isAdmin(u)) throw new BizError(ErrorCode.PERMISSION_DENIED);
  }

  // —— 小程序（公开）

  @Public()
  @Get('marketing/home')
  home() {
    return this.marketing.getHome();
  }

  @Public()
  @Get('marketing/invite/:code')
  invite(@Param('code') code: string) {
    return this.marketing.getInviter(code);
  }

  /** 埋点：公开接口，带了有效登录凭证就记 userId（只做统计，不校验会话，凭证无效也照收） */
  @Public()
  @Post('track')
  track(@Req() req: any, @Body() body: any) {
    let userId: number | null = null;
    const token = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (token) {
      try {
        const p = verifyToken(token);
        if (p?.scope !== 'admin') userId = Number(p.uid) || null;
      } catch {
        /* 过期/无效凭证按匿名记 */
      }
    }
    return this.marketing.track(userId, body?.anonId ? String(body.anonId) : null, body?.events);
  }

  // —— 管理后台

  @UseGuards(JwtAuthGuard)
  @Get('admin/marketing/config')
  getConfig(@CurrentUser() u: any) {
    this.assertAdmin(u);
    return this.marketing.getConfig();
  }

  @UseGuards(JwtAuthGuard)
  @Put('admin/marketing/config')
  updateConfig(@CurrentUser() u: any, @Body() dto: any) {
    this.assertAdmin(u);
    return this.marketing.updateConfig(dto || {});
  }

  @UseGuards(JwtAuthGuard)
  @Get('admin/marketing/funnel')
  funnel(@CurrentUser() u: any, @Query('days') days = '7') {
    this.assertAdmin(u);
    return this.marketing.funnel(Number(days) || 7);
  }
}
