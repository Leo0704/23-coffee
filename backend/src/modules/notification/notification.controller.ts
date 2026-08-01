import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { NotificationService } from './notification.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/user.decorator';

@Controller('notifications')
@UseGuards(JwtAuthGuard)
export class NotificationController {
  constructor(private notif: NotificationService) {}

  @Get()
  list(@CurrentUser() u: any, @Query('page') page = '1', @Query('pageSize') ps = '20') {
    return this.notif.list(u.id, Number(page) || 1, Number(ps) || 20);
  }

  @Get('unread-count')
  unreadCount(@CurrentUser() u: any) {
    return this.notif.unreadCount(u.id);
  }

  @Post(':id/read')
  read(@CurrentUser() u: any, @Param('id', ParseIntPipe) id: number) {
    return this.notif.read(u.id, id);
  }

  @Post('read-all')
  readAll(@CurrentUser() u: any) {
    return this.notif.readAll(u.id);
  }
}