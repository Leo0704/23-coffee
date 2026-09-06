import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { QueueService } from '../../common/queue/queue.service';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as https from 'https';
import axios from 'axios';
import { Errors } from '../../common/utils/business';
import { code2Session, getWxAccessToken } from '../../common/utils/wx';
import { aesEncrypt, hashPhone } from '../../common/utils/crypto';
import { pickupCodeOnPay } from '../../common/utils/id';
import { MemberService } from '../member/member.service';
import { MaterialService } from '../material/material.service';
import { getLogger } from '../../common/logger/logger';

const logger = getLogger('Payment');

@Injectable()
export class PaymentService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private member: MemberService,
    private material: MaterialService,
    private queue: QueueService,
  ) {}

  private getMchKey() { return process.env.WX_PAY_KEY || ''; }
  private getMchId() { return process.env.WX_MCH_ID || ''; }

  async handleWxCallback(xmlOrJson: any): Promise<string> {
    const fail = (msg: string) =>
      `<xml><return_code><![CDATA[FAIL]]></return_code><return_msg><![CDATA[${msg}]]></return_msg></xml>`;
    const success =
      '<xml><return_code><![CDATA[SUCCESS]]></return_code><return_msg><![CDATA[OK]]></return_msg></xml>';

    // 微信发的是 XML 字符串；解析成对象
    const data = typeof xmlOrJson === 'string' ? this.fromXml(xmlOrJson) : xmlOrJson;
    // 传输层状态
    if (data.return_code !== 'SUCCESS') return fail('return_code not success');
    // 核对商户号：防止把别的商户的回调当成自己的
    if (this.getMchId() && data.mch_id !== this.getMchId()) return fail('mch_id mismatch');
    // 验签：用商户密钥核对签名，防止伪造回调骗发货
    if (!this.verifySign(data)) return fail('sign error');
    // 业务结果
    if (data.result_code !== 'SUCCESS') return fail('result_code not success');

    const orderNo = data.out_trade_no;
    const tradeNo = data.transaction_id;
    const order = await (this.prisma as any).order.findUnique({ where: { orderNo } });
    if (!order) return fail('order not found');
    // 校验金额：回调金额（分）必须与订单实付一致，防止被篡改少付
    if (Number(data.total_fee) !== order.finalAmount) return fail('amount mismatch');
    // 已取消后又付成功：立刻原路退，避免「钱进账、货没出」
    if (order.status === 10) {
      try {
        await this.refundLatePayment(order, tradeNo);
        return success;
      } catch (e: any) {
        // 回 FAIL 让微信重试；本地定时任务也会补退
        logger.error({ orderId: order.id, err: e?.message || e }, 'wx-callback late-pay-refund');
        return fail('late refund failed');
      }
    }
    // 幂等：非待付款状态说明已处理过，微信可能重复通知，直接回成功避免重复入账
    if (order.status !== 1) return success;

    const svc = this.prisma as any;
    // 条件更新：只有状态仍为"待付款"的订单才入账；并发重复回调第二次 count=0，直接回成功（幂等）
    const r = await svc.order.updateMany({
      where: { id: order.id, status: 1 },
      data: {
        status: 2,
        payTime: new Date(),
        payTradeNo: tradeNo,
        paidAmount: order.finalAmount,
        payMethod: 1,
        pickupCode: pickupCodeOnPay(order.deliveryType),
      },
    });
    if (r.count !== 1) return success;
    // 确认抢到状态翻转后再写日志/流水，避免重复回调重复记账
    await svc.$transaction([
      svc.orderStatusLog.create({
        data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 1, note: 'wx-callback' },
      }),
      svc.paymentTransaction.upsert({
        where: { tradeNo },
        create: { orderId: order.id, userId: order.userId, type: 1, amount: order.finalAmount, tradeNo, status: 2, finishedAt: new Date() },
        update: { status: 2, finishedAt: new Date() },
      }),
    ]);
    try {
      await this.member.onOrderPaid(order.id);
    } catch (e: any) {
      // 会员副作用失败不阻断支付回包，避免微信反复重试；记日志人工排查
      logger.error({ orderId: order.id, err: e?.message || e }, 'member.onOrderPaid');
    }
    // 支付成功后按配方扣耗材（幂等，失败不影响支付回包，定时补跑兜底）
    try {
      await this.material.deductForOrder(order.id);
    } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'material.deductForOrder');
    }
    this.queue.enqueueNotify({ type: 'order-paid', orderId: order.id });
    return success;
  }

  async recordSubscribe(body: { openid: string; templateId: string; status: string }) {
    return { ok: true };
  }

  async decryptPhone(body: { encryptedData: string; iv: string; code: string }) {
    if (!body.code || !body.encryptedData || !body.iv) throw Errors.phoneNotAuth();
    // 用登录 code 向微信换取 session_key，再用它解开手机号密文
    const session = await code2Session(body.code);
    let data: any;
    try {
      data = this.decryptWxData(session.session_key, body.encryptedData, body.iv);
    } catch {
      throw Errors.phoneNotAuth();
    }
    const phone = data.purePhoneNumber || data.phoneNumber;
    if (!phone) throw Errors.phoneNotAuth();
    // 落库到对应用户（按 openid 定位）：手机号加密存储 + 哈希用于检索
    const user = await (this.prisma as any).user.findUnique({ where: { openid: session.openid } });
    if (user) {
      await (this.prisma as any).user.update({
        where: { id: user.id },
        data: { phoneEncrypted: aesEncrypt(phone), phoneHash: hashPhone(phone) },
      });
    }
    return { phone };
  }

  // 用微信 session_key 解密小程序返回的加密数据（AES-128-CBC，key/iv/密文均为 base64）
  private decryptWxData(sessionKey: string, encryptedData: string, iv: string): any {
    const decipher = crypto.createDecipheriv(
      'aes-128-cbc',
      Buffer.from(sessionKey, 'base64'),
      Buffer.from(iv, 'base64'),
    );
    decipher.setAutoPadding(true);
    const decoded = Buffer.concat([
      decipher.update(Buffer.from(encryptedData, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    return JSON.parse(decoded);
  }

  // JSAPI 签名：用 jsapi_ticket + url 按微信规范算 sha1，ticket 缓存到 Redis（有效期 2 小时）
  async jsapiConfig(url: string) {
    const ticket = await this.getJsapiTicket();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonceStr = crypto.randomBytes(16).toString('hex');
    const raw = `jsapi_ticket=${ticket}&noncestr=${nonceStr}&timestamp=${timestamp}&url=${url}`;
    const signature = crypto.createHash('sha1').update(raw).digest('hex');
    return { appId: process.env.WX_APPID, timestamp, nonceStr, signature };
  }

  private async getJsapiTicket(): Promise<string> {
    const cached = await this.redis.get('wx:jsapi_ticket');
    if (cached) return cached;
    const accessToken = await getWxAccessToken();
    const { data } = await axios.get(
      `https://api.weixin.qq.com/cgi-bin/ticket/getticket?access_token=${accessToken}&type=jsapi`,
    );
    if (data.errcode !== 0) throw Errors.wxApiError();
    await this.redis.set('wx:jsapi_ticket', data.ticket, 7000);
    return data.ticket as string;
  }

  async createJsapiOrder(orderId: number, openid: string) {
    const order = await (this.prisma as any).order.findUnique({ where: { id: orderId } });
    if (!order) throw Errors.paramInvalid('订单不存在');
    const nonce = crypto.randomBytes(16).toString('hex');
    const params: any = {
      appid: process.env.WX_APPID,
      mch_id: this.getMchId(),
      nonce_str: nonce,
      body: `23COFFEE-${order.orderNo}`,
      out_trade_no: order.orderNo,
      total_fee: order.finalAmount,
      spbill_create_ip: '127.0.0.1',
      notify_url: process.env.WX_NOTIFY_URL,
      trade_type: 'JSAPI',
      openid,
    };
    params.sign = this.sign(params);
    const xml = this.toXml(params);
    let pre: any;
    try {
      const { data } = await axios.post(process.env.WECHAT_PAY_API + '/pay/unifiedorder', xml, {
        headers: { 'Content-Type': 'application/xml' },
      });
      pre = this.fromXml(data);
    } catch {
      throw Errors.wxApiError();
    }
    if (pre.return_code !== 'SUCCESS' || pre.result_code !== 'SUCCESS') throw Errors.payFail();
    // 组装小程序 wx.requestPayment 需要的调起参数（package=prepay_id=xxx，并对其二次签名）
    const payParams: any = {
      appId: process.env.WX_APPID,
      timeStamp: String(Math.floor(Date.now() / 1000)),
      nonceStr: crypto.randomBytes(16).toString('hex'),
      package: `prepay_id=${pre.prepay_id}`,
      signType: 'MD5',
    };
    payParams.paySign = this.sign(payParams);
    return { prepayId: pre.prepay_id, payParams };
  }

  /** 关微信预支付单。paid=已付不能本地取消；其余都允许取消本地单。
   *  skip=接口异常（不可信，调用方不应据此取消）；absent/closed/未配置=可安全取消。 */
  async closeWxOrder(orderNo: string): Promise<'closed' | 'paid' | 'absent' | 'skip'> {
    const apiBase = process.env.WECHAT_PAY_API || '';
    // 未配置支付（开发环境）：无预支付单可关，本地直接取消是安全的
    if (!apiBase || !this.getMchId() || !this.getMchKey()) return 'absent';
    const nonce = crypto.randomBytes(16).toString('hex');
    const params: any = {
      appid: process.env.WX_APPID,
      mch_id: this.getMchId(),
      nonce_str: nonce,
      out_trade_no: orderNo,
    };
    params.sign = this.sign(params);
    try {
      const { data } = await axios.post(apiBase + '/pay/closeorder', this.toXml(params), {
        headers: { 'Content-Type': 'application/xml' },
        timeout: 8000,
      });
      const res = this.fromXml(data);
      if (res.return_code !== 'SUCCESS') return 'skip';
      if (res.result_code === 'SUCCESS') return 'closed';
      const err = String(res.err_code || '');
      if (err === 'ORDERPAID') return 'paid';
      if (err === 'ORDERCLOSED') return 'closed';
      if (err === 'ORDERNOTEXIST') return 'absent';
      return 'skip';
    } catch {
      // 网络/接口异常：不可信。返回 skip，调用方应拒绝本地取消，避免“钱付进来、单已取消”
      return 'skip';
    }
  }

  /** 已取消订单晚到付款：记账并原路退。已退过则跳过。 */
  async refundLatePayment(order: any, tradeNo: string) {
    const done = await (this.prisma as any).orderStatusLog.findFirst({
      where: { orderId: order.id, note: 'late-pay-auto-refund' },
    });
    if (done) return;
    await (this.prisma as any).order.updateMany({
      where: { id: order.id, payTradeNo: null },
      data: { payTradeNo: tradeNo, paidAmount: order.finalAmount, payMethod: 1 },
    });
    await (this.prisma as any).paymentTransaction.upsert({
      where: { tradeNo },
      create: {
        orderId: order.id,
        userId: order.userId,
        type: 1,
        amount: order.finalAmount,
        tradeNo,
        status: 2,
        finishedAt: new Date(),
      },
      update: { status: 2, finishedAt: new Date() },
    });
    await this.createRefund(order.id, order.finalAmount);
    await (this.prisma as any).orderStatusLog.create({
      data: { orderId: order.id, fromStatus: 10, toStatus: 10, operatorType: 1, note: 'late-pay-auto-refund' },
    });
  }

  async createRefund(orderId: number, amount: number) {
    const order = await (this.prisma as any).order.findUnique({ where: { id: orderId } });
    if (!order) throw Errors.orderNotFound();
    if (!this.getMchId() || !this.getMchKey()) throw Errors.paramInvalid('微信支付商户号/密钥未配置');
    const certPath = process.env.WX_PAY_CERT_PATH || '';
    const keyPath = process.env.WX_PAY_KEY_PATH || '';
    // 退款接口要求商户证书（双向 TLS），未配置证书时无法发起
    if (!certPath || !keyPath) throw Errors.paramInvalid('微信退款证书未配置（WX_PAY_CERT_PATH/WX_PAY_KEY_PATH），无法自动退款');
    const nonce = crypto.randomBytes(16).toString('hex');
    const params: any = {
      appid: process.env.WX_APPID,
      mch_id: this.getMchId(),
      nonce_str: nonce,
      out_trade_no: order.orderNo,
      out_refund_no: `RF${order.orderNo}`,
      total_fee: order.finalAmount,
      refund_fee: amount,
    };
    params.sign = this.sign(params);
    const xml = this.toXml(params);
    try {
      const agent = new https.Agent({
        cert: fs.readFileSync(certPath),
        key: fs.readFileSync(keyPath),
      });
      const { data } = await axios.post(process.env.WECHAT_PAY_API + '/secapi/pay/refund', xml, {
        headers: { 'Content-Type': 'application/xml' },
        httpsAgent: agent,
      });
      const res = this.fromXml(data);
      if (res.return_code !== 'SUCCESS' || res.result_code !== 'SUCCESS') throw Errors.payFail();
      // 回填微信退款单号，便于对账
      try {
        await this.member.onOrderRefunded(orderId, amount);
      } catch (e: any) {
        logger.error({ orderId, err: e?.message || e }, 'member.onOrderRefunded');
      }
      return { ok: true, refundId: res.refund_id };
    } catch {
      throw Errors.wxApiError();
    }
  }

  private sign(params: any): string {
    const sorted = Object.keys(params).sort().filter((k) => params[k] !== undefined && params[k] !== '').map((k) => `${k}=${params[k]}`).join('&');
    return crypto.createHash('md5').update(sorted + '&key=' + this.getMchKey()).digest('hex').toUpperCase();
  }

  // 校验微信回调签名：剔除 sign 字段后按 v2 规则重算，与回调携带的 sign 比对
  private verifySign(params: any): boolean {
    const recv = params.sign;
    if (!recv || !this.getMchKey()) return false;
    const sorted = Object.keys(params)
      .filter((k) => k !== 'sign' && params[k] !== undefined && params[k] !== '')
      .sort()
      .map((k) => `${k}=${params[k]}`)
      .join('&');
    const calc = crypto.createHash('md5').update(sorted + '&key=' + this.getMchKey()).digest('hex').toUpperCase();
    return calc === String(recv).toUpperCase();
  }

  private toXml(obj: any): string {
    return '<xml>' + Object.keys(obj).map((k) => `<${k}>${obj[k]}</${k}>`).join('') + '</xml>';
  }

  private fromXml(xml: string): any {
    const out: any = {};
    // 微信回调 XML 形如 <xml><a>x</a><b>y</b></xml>：先剥掉根标签，再逐个匹配平铺子标签
    const body = xml.replace(/^<\?xml[\s\S]*?\?>\s*/, '').replace(/^<xml>/, '').replace(/<\/xml>\s*$/, '').trim();
    const re = /<(\w+)>([\s\S]*?)<\/\1>/g;
    let m;
    while ((m = re.exec(body))) {
      const cdata = m[2].match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
      out[m[1]] = cdata ? cdata[1] : m[2];
    }
    return out;
  }
}