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
  async callback(@Req() req: Request & { rawBody?: string }, @Res() res: Response) {
    // V3 回调是 JSON。验签必须用**未被解析的原始请求体**（签名是对原始报文算的），
    // 所以从 rawBody 取——它在 main.ts 里由 json parser 的 verify 回调挂上去。
    // 应答改为 JSON；失败要回 4xx/5xx，微信才会按策略重试。
    const raw = req.rawBody ?? (typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));
    const result = await this.payment.handleWxCallback(raw, {
      timestamp: req.header('Wechatpay-Timestamp'),
      nonce: req.header('Wechatpay-Nonce'),
      signature: req.header('Wechatpay-Signature'),
      serial: req.header('Wechatpay-Serial'),
    });
    res.status(result.status).type('application/json').send(result.body);
  }

  @Public()
  @Get('wx/subscribe-templates')
  subscribeTemplates() {
    return this.notification.subscribeTemplates();
  }

  @Public()
  @Post('wx/jsapi-config')
  async jsapiConfig(@Body() body: { url: string }) {
    return this.payment.jsapiConfig(body.url);
  }
}