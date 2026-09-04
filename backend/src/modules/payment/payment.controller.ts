import { Body, Controller, Get, Post, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { PaymentService } from './payment.service';
import { NotificationService } from '../notification/notification.service';
import { Public } from '../../common/decorators/public.decorator';

@Controller()
export class PaymentController {
  constructor(private payment: PaymentService, private notification: NotificationService) {}

  @Public()
  @Post('internal/payment/wx-callback')
  async callback(@Req() req: Request, @Res() res: Response) {
    // 微信发来的是 XML 字符串（由 text 解析器放入 req.body），应答也必须是 XML
    const xml = await this.payment.handleWxCallback(req.body);
    res.type('application/xml').send(xml);
  }

  @Public()
  @Get('wx/subscribe-templates')
  subscribeTemplates() {
    return this.notification.subscribeTemplates();
  }

  @Public()
  @Post('wx/subscribe-message')
  async subscribeMessage(@Body() body: { openid: string; templateId: string; status: string }) {
    return this.payment.recordSubscribe(body);
  }

  @Public()
  @Post('wx/decrypt-phone')
  async decryptPhone(@Body() body: { encryptedData: string; iv: string; code: string }) {
    return this.payment.decryptPhone(body);
  }

  @Public()
  @Post('wx/jsapi-config')
  async jsapiConfig(@Body() body: { url: string }) {
    return this.payment.jsapiConfig(body.url);
  }
}