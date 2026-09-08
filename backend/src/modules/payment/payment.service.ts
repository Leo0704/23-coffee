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
    // 混合单组（G 开头）：一次付款激活组内全部待付订单
    if (typeof orderNo === 'string' && orderNo.startsWith('G')) {
      return this.handleWxGroupCallback(orderNo, tradeNo, Number(data.total_fee));
    }
    // 会员充值（R 开头）：入账余额+发赠券
    if (typeof orderNo === 'string' && orderNo.startsWith('R')) {
      return this.handleWxRechargeCallback(orderNo, tradeNo, Number(data.total_fee));
    }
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
    // M1 跨渠道双扣：订单已用其它方式付清(status=2/8)后，另一笔微信支付才到账 →
    // 同笔已处理（payTradeNo 相同）回成功；新的一笔真实扣款绝不静默吞——记流水并原路退
    if (order.status !== 1) {
      if (order.payTradeNo === tradeNo) return success; // 同笔已处理（含已退）
      const journaled = await (this.prisma as any).paymentTransaction.findUnique({ where: { tradeNo } });
      if (journaled) return success; // 该笔微信款已入账流水（退款流水以 tradeNo 幂等），防重复退
      try {
        await this.refundLatePayment(order, tradeNo);
        return success;
      } catch (e: any) {
        logger.error({ orderId: order.id, tradeNo, err: e?.message || e }, 'wx-callback cross-channel refund');
        return fail('cross-channel refund failed');
      }
    }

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

  /** 混合单组回调：微信付的是组号。校验金额后，把组内全部待付子单一次激活。
   *  激活在各子单上独立幂等（各自 status/取码/扣料/会员副作用），重复回调安全。 */
  private async handleWxGroupCallback(groupNo: string, tradeNo: string, totalFee: number): Promise<string> {
    const svc = this.prisma as any;
    const g = await svc.orderGroup.findUnique({ where: { groupNo } });
    if (!g) return '<xml><return_code><![CDATA[FAIL]]></return_code><return_msg><![CDATA[group not found]]></return_msg></xml>';
    if (Number(totalFee) !== g.finalAmount) return '<xml><return_code><![CDATA[FAIL]]></return_code><return_msg><![CDATA[amount mismatch]]></return_msg></xml>';
    const orders = await svc.order.findMany({ where: { groupId: g.id, status: 1 } });
    // 可完整交付判定：有待付子单 且 子单合计==整组应收 且 组仍待付。任一不满足 = 状态已漂移
    // （组被并发取消 / 子单被超时任务清掉 / 金额对不上）→ 绝不部分入账，走取消保护退款
    const creditSum = orders.reduce((a: number, o: any) => a + (Number(o.finalAmount) || 0), 0);
    const canCredit = orders.length > 0 && creditSum === Number(g.finalAmount) && g.status === 1;
    if (!canCredit) {
      // 钱到账但货无法完整给：取消保护——不静默落袋，整组原路退款（幂等门闩+定时补退见 refundCancelledGroup）
      await this.refundCancelledGroup(svc, g, tradeNo);
      return '<xml><return_code><![CDATA[SUCCESS]]></return_code><return_msg><![CDATA[OK]]></return_msg></xml>';
    }
    // 激活整组：先抢组 1→2 且必须 count===1。组在读取后被并发取消时 count=0 → 转取消保护退款，不激活任何子单
    const claimedGroup = await svc.orderGroup.updateMany({
      where: { id: g.id, status: 1 },
      data: { status: 2, payTime: new Date(), payTradeNo: tradeNo, paidAmount: g.finalAmount, payMethod: 1 },
    });
    if (claimedGroup.count !== 1) {
      await this.refundCancelledGroup(svc, g, tradeNo);
      return '<xml><return_code><![CDATA[SUCCESS]]></return_code><return_msg><![CDATA[OK]]></return_msg></xml>';
    }
    // 记一笔支付流水（挂第一子单，金额=整组；对账/退款都按它）
    try {
      await svc.paymentTransaction.upsert({
        where: { tradeNo },
        create: { orderId: orders[0].id, userId: g.userId, type: 1, amount: g.finalAmount, tradeNo, status: 2, finishedAt: new Date() },
        update: { status: 2, finishedAt: new Date() },
      });
    } catch (e: any) {
      logger.error({ groupId: g.id, err: e?.message || e }, 'wx-group payment-tx');
    }
    for (const order of orders) {
      try {
        const r = await svc.order.updateMany({
          where: { id: order.id, status: 1 },
          data: {
            status: 2, payTime: new Date(), payTradeNo: tradeNo, paidAmount: order.finalAmount, payMethod: 1,
            pickupCode: pickupCodeOnPay(order.deliveryType),
          },
        });
        if (r.count !== 1) continue;
        await svc.orderStatusLog.create({
          data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 1, note: 'wx-callback-group' },
        });
        try {
          await this.material.deductForOrder(order.id);
        } catch (e: any) {
          logger.error({ orderId: order.id, err: e?.message || e }, 'material.deductForOrder group');
        }
        try {
          await this.member.onOrderPaid(order.id);
        } catch (e: any) {
          logger.error({ orderId: order.id, err: e?.message || e }, 'member.onOrderPaid group');
        }
      } catch (e: any) {
        logger.error({ orderId: order.id, err: e?.message || e }, 'wx-group order-activate');
      }
    }
    return '<xml><return_code><![CDATA[SUCCESS]]></return_code><return_msg><![CDATA[OK]]></return_msg></xml>';
  }

  /** 取消保护退款：组已非「可完整交付」却收到付款 → 置取消并整组原路退款。
   *  幂等：updateMany(payTradeNo:null) 抢到首次写入(count=1)才发起退款，并发/重放 count=0 直接跳过防重复退。
   *  退款失败不丢账：组已带 payTradeNo，retryLatePayRefunds 每 3 分钟按「子单缺退款标记」捞组补退。 */
  private async refundCancelledGroup(svc: any, g: any, tradeNo: string) {
    const claimed = await svc.orderGroup.updateMany({
      where: { id: g.id, payTradeNo: null },
      data: { status: 10, payTime: new Date(), payTradeNo: tradeNo, paidAmount: g.finalAmount, payMethod: 1 },
    });
    if (claimed.count !== 1) return; // 已被并发处理（已退/已激活），跳过防重复
    try {
      await this.refundLateGroupPayment(g, tradeNo);
    } catch (e: any) {
      logger.error({ groupNo: g.groupNo, tradeNo, err: e?.message || e }, 'wx-group-callback refund-failed will-retry');
    }
  }

  /** 充值回调（单号 R 开头）：幂等入账。入账四步（置2+加余额+流水+赠券）在同一个事务里，
   *  任何一步失败整体回滚、status 保持 1，微信重试会完整重走——杜绝「状态已 2 但余额没到」的永久不一致。 */
  private async handleWxRechargeCallback(rechargeNo: string, tradeNo: string, totalFee: number): Promise<string> {
    const svc = this.prisma as any;
    const failXml = (m: string) => `<xml><return_code><![CDATA[FAIL]]></return_code><return_msg><![CDATA[${m}]]></return_msg></xml>`;
    const okXml = '<xml><return_code><![CDATA[SUCCESS]]></return_code><return_msg><![CDATA[OK]]></return_msg></xml>';
    const rc = await svc.rechargeOrder.findUnique({ where: { rechargeNo } });
    if (!rc) return failXml('recharge not found');
    if (Number(totalFee) !== rc.amount) return failXml('amount mismatch');
    if (rc.status !== 1) return okXml; // 已到账/幂等

    // 赠券优先用下单快照（新单）；旧单（快照为空）回退读档位当前配置
    let giftCouponId: number | null = rc.couponId ?? null;
    let giftCount = rc.giftCount ?? 0;
    if (giftCouponId == null && rc.tierId) {
      const tier = await svc.rechargeTier.findUnique({ where: { id: rc.tierId } });
      if (tier) {
        giftCouponId = tier.couponId ?? null;
        giftCount = tier.giftCount ?? 0;
      }
    }
    const coupon = giftCouponId != null && giftCount > 0
      ? await svc.coupon.findUnique({ where: { id: giftCouponId } })
      : null;
    const now = new Date();
    const validTo = coupon ? new Date(now.getTime() + (coupon.validDays || 90) * 86400e3) : null;

    try {
      await this.prisma.$transaction(async (tx: any) => {
        // 幂等抢占：只有抢到 status 1→2 的那次回调才入账；并发重复回调 count=0 无写入、空事务提交
        const claimed = await tx.rechargeOrder.updateMany({
          where: { rechargeNo, status: 1 },
          data: { status: 2, payTime: new Date(), payTradeNo: tradeNo },
        });
        if (claimed.count !== 1) return;
        await tx.user.update({ where: { id: rc.userId }, data: { balance: { increment: rc.amount } } });
        await tx.balanceLog.create({
          data: {
            userId: rc.userId, amount: rc.amount, type: 1, orderId: null, operatorId: null,
            remark: `在线充值 ${(rc.amount / 100).toFixed(0)} 元`,
          },
        });
        if (coupon && validTo) {
          for (let i = 0; i < giftCount; i++) {
            await tx.userCoupon.create({
              data: { userId: rc.userId, couponId: coupon.id, status: 1, validFrom: now, validTo },
            });
          }
        }
      });
      return okXml; // 成功或并发幂等重复都回成功
    } catch (e: any) {
      // 事务已整体回滚（含 status→2），微信重试会完整重走全流程
      logger.error({ rechargeNo, err: e?.message || e }, 'recharge credit failed, will retry');
      return failXml('credit failed');
    }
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
    return this.createJsapiByNo(order.orderNo, order.finalAmount, openid);
  }

  /** 充值：按充值单号发起微信支付 */
  async createJsapiRecharge(rechargeNo: string, amount: number, openid: string) {
    return this.createJsapiByNo(rechargeNo, amount, openid);
  }

  /** 合并支付组：微信只认组号一次付，回调按组激活组内全部订单 */
  async createJsapiGroup(groupId: number, openid: string) {
    const g = await (this.prisma as any).orderGroup.findUnique({
      where: { id: groupId },
      include: { orders: { where: { deletedAt: null } } },
    });
    if (!g) throw Errors.paramInvalid('合并单不存在');
    if (g.status !== 1) throw Errors.paramInvalid('合并单状态错误');
    return this.createJsapiByNo(g.groupNo, g.finalAmount, openid);
  }

  // 统一拼 JSAPI 预支付（order/group 通用），out_trade_no 唯一即可
  private async createJsapiByNo(outTradeNo: string, totalFee: number, openid: string) {
    const nonce = crypto.randomBytes(16).toString('hex');
    const params: any = {
      appid: process.env.WX_APPID,
      mch_id: this.getMchId(),
      nonce_str: nonce,
      body: `23COFFEE-${outTradeNo}`,
      out_trade_no: outTradeNo,
      total_fee: totalFee,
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

  /** 已取消组单晚到付款：记支付流水 + 以组号原路退。防重幂等见调用方（payTradeNo 门闩）。 */
  async refundLateGroupPayment(g: any, tradeNo: string) {
    // 支付流水必须挂真实子单（FK→order）：取组内任一子单作载体，金额=整组；对账/退款都按它
    const sub = await (this.prisma as any).order.findFirst({ where: { groupId: g.id } });
    if (!sub) {
      logger.error({ groupNo: g.groupNo, tradeNo }, 'wx-group late-pay: no sub-order, cannot journal');
      return;
    }
    await (this.prisma as any).paymentTransaction.upsert({
      where: { tradeNo },
      create: {
        orderId: sub.id,
        userId: g.userId,
        type: 1,
        amount: g.finalAmount,
        tradeNo,
        status: 2,
        finishedAt: new Date(),
      },
      update: { status: 2, finishedAt: new Date() },
    });
    // 组退款以组号为 out_trade_no（微信付的是组号）；out_refund_no 带组号前缀防与单号冲突。
    // 退款调用在前：失败时绝不落标记，交给定时补跑重试。
    const refundId = await this.wxRefund(g.groupNo, g.finalAmount, `RFG${g.groupNo}`, g.finalAmount);
    // 退款成功后才给全部子单打退款标记：补退任务按“存在无标记子单”捞组，
    // 打满后组不再命中，避免每个 cron 周期重复发起微信退款（死循环）。
    const ids = await (this.prisma as any).order.findMany({ where: { groupId: g.id }, select: { id: true } });
    for (const s of ids) {
      await (this.prisma as any).orderStatusLog.create({
        data: { orderId: s.id, fromStatus: 10, toStatus: 10, operatorType: 1, note: 'group-late-pay-auto-refund' },
      });
    }
    logger.info({ groupNo: g.groupNo, tradeNo, refundId }, 'wx-group late-pay refunded');
  }

  async createRefund(orderId: number, amount: number) {
    const order = await (this.prisma as any).order.findUnique({ where: { id: orderId } });
    if (!order) throw Errors.orderNotFound();
    const refundId = await this.wxRefund(order.orderNo, amount, `RF${order.orderNo}`, order.finalAmount);
    // 退款到账后置「权益待回滚(1)」：回滚成功置 2。若进程在两步之间崩溃/回滚失败，
    // 状态停留 1，由 retryRefundSettles 每 3 分钟补跑收敛（现金已退、积分/累计/券必回滚，不永久错账）
    await (this.prisma as any).order.updateMany({
      where: { id: orderId },
      data: { refundSettled: 1, refundSettledAmount: amount },
    });
    try {
      await this.member.onOrderRefunded(orderId, amount);
      await (this.prisma as any).order.updateMany({
        where: { id: orderId, refundSettled: 1 },
        data: { refundSettled: 2 },
      });
    } catch (e: any) {
      // 留在 1，交给补跑任务重试
      logger.error({ orderId, err: e?.message || e }, 'member.onOrderRefunded will-retry');
    }
    return { ok: true, refundId };
  }

  /**
   * 微信原路退款（底层：out_trade_no 可以是单号或组号）。
   * 需要商户证书（双向 TLS），未配置证书/商户号时抛错，交给上层降级（回 FAIL 让微信重试 / 定时补跑）。
   * 返回微信退款单号。
   */
  private async wxRefund(outTradeNo: string, amount: number, outRefundNo: string, totalFee: number): Promise<string> {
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
      out_trade_no: outTradeNo,
      out_refund_no: outRefundNo,
      total_fee: totalFee,
      refund_fee: amount,
    };
    params.sign = this.sign(params);
    const xml = this.toXml(params);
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
    return res.refund_id;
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