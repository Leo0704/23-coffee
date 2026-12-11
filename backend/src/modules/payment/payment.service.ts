import { Injectable, Inject, forwardRef } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { sendAlert } from '../../common/alert/alert';
import { RedisService } from '../../common/redis/redis.service';
import { QueueService } from '../../common/queue/queue.service';
import * as crypto from 'crypto';
import axios from 'axios';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { getWxAccessToken } from '../../common/utils/wx';
import * as wxpayV3 from '../../common/utils/wxpay-v3';
import { genUniquePickupCode } from '../order/order.helpers';
import { getLogger } from '../../common/logger/logger';
import { MembershipService } from '../membership/membership.service';
import { MEMBER } from '../membership/membership.constants';

const logger = getLogger('Payment');

@Injectable()
export class PaymentService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private queue: QueueService,
    @Inject(forwardRef(() => MembershipService)) private membership: MembershipService,
  ) {}

  private getMchId() { return wxpayV3.getMchId(); }

  /** V3 回调的应答：成功 200；失败用 4xx/5xx，微信见到非 2xx 才会重试。 */
  private v3Ok() {
    return { status: 200, body: { code: 'SUCCESS', message: '成功' } };
  }
  private v3Fail(message: string, status = 400) {
    return { status, body: { code: 'FAIL', message } };
  }

  /**
   * 微信支付 V3 回调入口：验签 → 解密 → 分派。
   * rawBody 必须是**未经 JSON 解析的原始请求体**（验签要对它算签名串），
   * 请求头取 Wechatpay-Timestamp / -Nonce / -Signature / -Serial。
   */
  async handleWxCallback(
    rawBody: string,
    headers: { timestamp?: string; nonce?: string; signature?: string; serial?: string },
  ): Promise<{ status: number; body: any }> {
    // 验签：防止伪造回调骗发货。验不过一律拒收。
    if (
      !wxpayV3.verifyNotifySignature({
        timestamp: headers.timestamp || '',
        nonce: headers.nonce || '',
        body: rawBody,
        signature: headers.signature || '',
      })
    ) {
      logger.warn({ serial: headers.serial }, 'wx-callback v3 sign error');
      return this.v3Fail('sign error', 401);
    }

    // 解密 resource 拿交易明文
    let data: any;
    try {
      const parsed = JSON.parse(rawBody);
      // 只处理支付成功事件；其它事件（如退款结果）直接回成功，避免微信反复重推
      if (parsed.event_type && parsed.event_type !== 'TRANSACTION.SUCCESS') return this.v3Ok();
      data = wxpayV3.decryptResource(parsed.resource || {});
    } catch (e: any) {
      logger.error({ err: e?.message || e }, 'wx-callback v3 decrypt failed');
      return this.v3Fail('decrypt error');
    }

    // 验签 + 解密都过了 → 交共用分派入账。与「主动查单」走同一条路，两边校验口径不会分叉。
    return this.settleWxTransaction(data);
  }

  /**
   * 交易入账分派：**回调与主动查单共用这一份**。入参是已确认真实性的 V3 交易明文
   * （回调路径来自"验签通过 + AES-GCM 解密"，查单路径来自"微信查单接口的返回"）。
   * 全程幂等：状态门闩（status 1→2 条件更新）+ 流水按 tradeNo upsert，
   * 所以同一笔钱被回调投一次、再被查单补一次，也只入账一次。
   */
  async settleWxTransaction(data: any): Promise<{ status: number; body: any }> {
    const orderNo = data.out_trade_no;
    const tradeNo = data.transaction_id;
    const totalFee = Number(data.amount?.total);
    // 核对商户号：防止把别的商户的回调当成自己的
    if (data.mchid && this.getMchId() && data.mchid !== this.getMchId()) return this.v3Fail('mchid mismatch');
    // 交易状态：V2 的 result_code 在 V3 里叫 trade_state
    if (data.trade_state !== 'SUCCESS') return this.v3Fail('trade_state not success');

    // 混合单组（G 开头）：一次付款激活组内全部待付订单
    if (typeof orderNo === 'string' && orderNo.startsWith('G')) {
      const res = await this.handleWxGroupCallback(orderNo, tradeNo, totalFee);
      return res.ok ? this.v3Ok() : this.v3Fail(res.message, res.status);
    }
    if (typeof orderNo === 'string' && orderNo.startsWith('R')) {
      const res = await this.handleWxRechargeCallback(orderNo, tradeNo, totalFee);
      return res.ok ? this.v3Ok() : this.v3Fail(res.message);
    }
    const order = await this.prisma.order.findUnique({ where: { orderNo } });
    if (!order) return this.v3Fail('order not found');
    // 组唯一状态源：组子单的付款事实只属于 OrderGroup（付款走 G 开头的 groupNo）。
    // 子单号出现在这里 = 有人绕过 API 单独拉起了子单支付（或历史遗留预支付单）。
    // 绝不能当普通单入账：那会让子单 status=2 而组仍待付，金额与组状态永久分叉。
    // 处理口径与「已取消仍收到付款」一致：钱如实落流水 + 提醒店主核对，不动子单支付事实。
    if (order.groupId != null) {
      try {
        await this.journalUnexpectedPayment(order, tradeNo, totalFee, '组合单子单收到单独付款');
        return this.v3Ok();
      } catch (e: any) {
        logger.error({ orderId: order.id, tradeNo, err: e?.message || e }, 'wx-callback group-sub paid journal');
        return this.v3Fail('journal failed', 500);
      }
    }
    // 校验金额：回调金额（分）必须与订单实付一致，防止被篡改少付
    // 不匹配 = 微信侧可能真金已到账但本地拒收入账，店主必须知道（只回 FAIL 会随重试耗尽无痕消失）
    if (totalFee !== order.finalAmount) {
      logger.error({ orderId: order.id, orderNo, totalFee, expected: order.finalAmount }, 'wx-callback amount mismatch');
      void this.alertAmountMismatchOnce(tradeNo, '订单', orderNo, totalFee, order.finalAmount);
      return this.v3Fail('amount mismatch');
    }
    // 已取消后又付成功：线上不做退款通道（店主决定不做退款），款项如实落账并提醒店主核对
    if (order.status === 10) {
      try {
        await this.journalUnexpectedPayment(order, tradeNo, totalFee, '订单已取消仍收到付款');
        return this.v3Ok();
      } catch (e: any) {
        logger.error({ orderId: order.id, err: e?.message || e }, 'wx-callback late-paid journal');
        return this.v3Fail('journal failed', 500);
      }
    }
    // M1 跨渠道/重复扣款：订单已用其它方式付清(status=2/8)后，另一笔微信支付才到账 →
    // 同笔已处理（payTradeNo 相同）回成功；新的一笔真实扣款不静默吞、也不自动退（线上无退款通道）——
    // 记流水 + 提醒店主核对
    if (order.status !== 1) {
      if (order.payTradeNo === tradeNo) {
        // 同笔已处理。流水必须在：旧实现先改状态再另开事务写流水，中途失败后重投会在这里短路，流水永远补不上。
        try {
          await this.repairPaidLedger({
            orderId: order.id,
            userId: order.userId,
            amount: order.finalAmount,
            tradeNo,
            note: 'wx-callback',
          });
        } catch (e: any) {
          logger.error({ orderId: order.id, tradeNo, err: e?.message || e }, 'wx-callback ledger repair');
          return this.v3Fail('ledger repair failed', 500);
        }
        return this.v3Ok();
      }
      const journaled = await this.prisma.paymentTransaction.findUnique({ where: { tradeNo } });
      if (journaled) return this.v3Ok(); // 该笔微信款已入账流水（按 tradeNo 幂等），防重复记账
      try {
        // 已付清后另有新的一笔到账（跨渠道/重复扣款）：记流水 + 提醒店主核对（不自动退）
        await this.journalUnexpectedPayment(order, tradeNo, totalFee, '订单已付清后另有到账');
        return this.v3Ok();
      } catch (e: any) {
        logger.error({ orderId: order.id, tradeNo, err: e?.message || e }, 'wx-callback extra-paid journal');
        return this.v3Fail('extra-paid journal failed', 500);
      }
    }

    const svc = this.prisma;
    // 状态翻转、状态日志、支付流水必须同一次提交。
    // 先改已付款再另开事务写流水：第二步失败后微信重投会因为 payTradeNo 已写上而短路成功，流水永远补不上。
    let claimed = false;
    try {
      claimed = await svc.$transaction(async (tx: Prisma.TransactionClient) => {
        const pickupCode = await genUniquePickupCode(tx, order.shopId, order.pickupDate, order.deliveryType);
        const r = await tx.order.updateMany({
          where: { id: order.id, status: 1 },
          data: {
            status: 2,
            payTime: new Date(),
            payTradeNo: tradeNo,
            paidAmount: order.finalAmount,
            payMethod: 1,
            pickupCode,
          },
        });
        if (r.count !== 1) return false;
        await this.writePaidLedger(tx, {
          orderId: order.id,
          userId: order.userId,
          amount: order.finalAmount,
          tradeNo,
          note: 'wx-callback',
        });
        return true;
      });
    } catch (e: any) {
      logger.error({ orderId: order.id, tradeNo, err: e?.message || e }, 'wx-callback settle tx');
      return this.v3Fail('settle tx failed', 500);
    }
    if (!claimed) {
      // 抢不到「待付款→已付款」这一格有两种情况，必须分开对待：
      //   ① 同一笔通知重投（payTradeNo 相同）→ 幂等，直接回成功；
      //   ② 另一笔真实付款刚好赢了（顾客先拉起微信支付，又用余额付了）→
      //      钱收了、账里却既没这笔流水也没任何告警，店主永远不会知道。
      // 原来这里一律 v3Ok()，把 ② 静默吞掉（实测：强制交错下流水 0 条、异常到账提醒 0 条）。
      const fresh = await svc.order.findUnique({ where: { id: order.id } });
      if (fresh && fresh.payTradeNo !== tradeNo) {
        const journaled = await svc.paymentTransaction.findUnique({ where: { tradeNo } });
        if (!journaled) {
          try {
            await this.journalUnexpectedPayment(fresh, tradeNo, totalFee, '订单已被其他方式付清，此笔微信款已到账');
          } catch (e: any) {
            logger.error({ orderId: order.id, tradeNo, err: e?.message || e }, 'wx-callback race-loser journal');
            return this.v3Fail('race-loser journal failed', 500);
          }
        }
      } else if (fresh && fresh.payTradeNo === tradeNo) {
        try {
          await this.repairPaidLedger({
            orderId: fresh.id,
            userId: fresh.userId,
            amount: fresh.finalAmount,
            tradeNo,
            note: 'wx-callback',
          });
        } catch (e: any) {
          logger.error({ orderId: order.id, tradeNo, err: e?.message || e }, 'wx-callback ledger repair');
          return this.v3Fail('ledger repair failed', 500);
        }
      }
      return this.v3Ok();
    }
    // 原料库存已下线：支付回调只做状态/流水/会员/通知，不再扣料。
    this.queue.enqueueNotify({ type: 'order-paid', orderId: order.id });
    try {
      await this.membership.onOrderPaid(order.id);
    } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'member.onOrderPaid');
    }
    return this.v3Ok();
  }

  /** 混合单组回调：微信付的是组号。校验金额后，把组内全部待付子单一次激活。
   *  激活在各子单上独立幂等（各自 status/取码/扣料），重复回调安全。 */
  private async handleWxGroupCallback(
    groupNo: string,
    tradeNo: string,
    totalFee: number,
  ): Promise<{ ok: boolean; message: string; status?: number }> {
    const svc = this.prisma;
    const g = await svc.orderGroup.findUnique({ where: { groupNo } });
    if (!g) return { ok: false, message: 'group not found' };
    if (Number(totalFee) !== g.finalAmount) {
      logger.error({ groupId: g.id, groupNo, totalFee, expected: g.finalAmount }, 'wx-group amount mismatch');
      void this.alertAmountMismatchOnce(tradeNo, '组合单', groupNo, totalFee, g.finalAmount);
      return { ok: false, message: 'amount mismatch' };
    }
    // 同笔重投（微信会重复投递同一条结果通知，transaction_id 不变）：组已由本次这同一笔款
    // 激活 → 直接回成功。绝不能往下走「取消保护」分支 —— 那会给店主发一条
    // 假的异常到账提醒，诱导店主把已经收到的钱退给顾客（系统不做退款）。
    // 单单路径一直有这道短路（见上面 handleWxCallback 里的 payTradeNo 比对），组路径此前漏了。
    if (g.payTradeNo === tradeNo) {
      try {
        await this.repairGroupPaidLedger(g, tradeNo);
        // 微信重投/定时补跑：组已由这笔款激活，但可能有子单上次没激活成功。
        // 旧实现直接 return，3 次都失败的那张子单就永久停在待付款（顾客不能再单独付，只能人工改库）。
        const pending = await svc.order.findMany({ where: { groupId: g.id, status: 1, deletedAt: null } });
        for (const order of pending) {
          try {
            await this.activateGroupSubWithRetry(order, tradeNo);
          } catch (e: any) {
            logger.error({ orderId: order.id, err: e?.message || e }, 'wx-group retry activation');
            return { ok: false, message: 'group sub retry failed', status: 500 };
          }
        }
      } catch (e: any) {
        logger.error({ groupId: g.id, tradeNo, err: e?.message || e }, 'wx-group ledger repair');
        return { ok: false, message: 'group ledger repair failed', status: 500 };
      }
      return { ok: true, message: 'OK' };
    }
    const orders = await svc.order.findMany({ where: { groupId: g.id, status: 1, deletedAt: null } });
    // 可完整交付判定：有待付子单 且 子单合计==整组应收 且 组仍待付。任一不满足 = 状态已漂移
    // （组被并发取消 / 子单被超时任务清掉 / 金额对不上）→ 绝不部分入账，走异常到账处理
    const creditSum = orders.reduce((a: number, o: any) => a + (Number(o.finalAmount) || 0), 0);
    const canCredit = orders.length > 0 && creditSum === Number(g.finalAmount) && g.status === 1;
    if (!canCredit) {
      // 钱到账但货无法完整给：不做退款（线上无退款通道），落账 + 提醒店主人工核对
      await this.journalCancelledGroupPaid(svc, g, tradeNo);
      return { ok: true, message: 'OK' };
    }
    // 组状态和支付流水同一次提交。写流水失败就整笔回滚，并回非 2xx，微信才会重试。
    // 旧实现把 upsert 的错误吃掉仍回成功：组已付、流水没有，重投又被 payTradeNo 短路掉。
    let claimedGroup = false;
    try {
      claimedGroup = await svc.$transaction(async (tx: Prisma.TransactionClient) => {
        const claimed = await tx.orderGroup.updateMany({
          where: { id: g.id, status: 1 },
          data: { status: 2, payTime: new Date(), payTradeNo: tradeNo, paidAmount: g.finalAmount, payMethod: 1 },
        });
        if (claimed.count !== 1) return false;
        await tx.paymentTransaction.upsert({
          where: { tradeNo },
          create: { orderId: orders[0].id, userId: g.userId, type: 1, amount: g.finalAmount, tradeNo, status: 2, finishedAt: new Date() },
          update: { status: 2, finishedAt: new Date() },
        });
        return true;
      });
    } catch (e: any) {
      logger.error({ groupId: g.id, tradeNo, err: e?.message || e }, 'wx-group settle tx');
      return { ok: false, message: 'group settle tx failed', status: 500 };
    }
    if (!claimedGroup) {
      const fresh = await svc.orderGroup.findUnique({ where: { id: g.id } });
      // 同一笔款的并发回调赢了：不能走「已取消仍收到付款」，否则会给店主发假的异常到账提醒。
      if (fresh?.payTradeNo === tradeNo) {
        try {
          await this.repairGroupPaidLedger(fresh, tradeNo);
        } catch (e: any) {
          logger.error({ groupId: g.id, tradeNo, err: e?.message || e }, 'wx-group ledger repair');
          return { ok: false, message: 'group ledger repair failed', status: 500 };
        }
        return { ok: true, message: 'OK' };
      }
      await this.journalCancelledGroupPaid(svc, fresh || g, tradeNo);
      return { ok: true, message: 'OK' };
    }
    // 逐子单激活。子单激活本身幂等（条件更新 status=1），所以瞬时失败可以安全重试。
    const failedSubs: number[] = [];
    for (const order of orders) {
      try {
        await this.activateGroupSubWithRetry(order, tradeNo);
      } catch (e: any) {
        logger.error({ orderId: order.id, err: e?.message || e }, 'wx-group order-activate failed');
        failedSubs.push(order.id);
      }
    }
    if (failedSubs.length) {
      // 钱已收、组已置已付款，但子单没激活 → 顾客端会显示「待付款」并能再付一次，必须让店主立刻知道。
      // 定时任务 retryGroupActivation 会继续补激活，这里只是同时告警。
      logger.error({ groupId: g.id, failedSubs }, 'wx-group activate incomplete');
      void sendAlert(
        '组合单子单激活失败',
        `组合单 ${g.groupNo}：子单 ${failedSubs.join(',')} 未激活成功，顾客端仍会显示待付款、可能重复付款，系统会自动重试，请留意`,
      ).catch((): void => undefined);
    }
    return { ok: true, message: 'OK' };
  }

  /** 幂等写组回调的 1→2 状态流水（状态已翻、流水缺失时补）。 */
  private async writeGroupPaidLogOnce(orderId: number): Promise<void> {
    const exists = await this.prisma.orderStatusLog.findFirst({
      where: { orderId, toStatus: 2, note: 'wx-callback-group' },
      select: { id: true },
    });
    if (exists) return;
    await this.prisma.orderStatusLog.create({
      data: { orderId, fromStatus: 1, toStatus: 2, operatorType: 1, note: 'wx-callback-group' },
    });
  }

  /** 激活一张组子单（幂等）：状态、取货码、流水、会员、通知。payMethod 缺省微信 1；定时补跑 0 元组时传 0。 */
  private async activateGroupSub(order: any, tradeNo: string | null, payMethod = 1): Promise<void> {
    const pickupCode = await genUniquePickupCode(this.prisma, order.shopId, order.pickupDate, order.deliveryType);
    const r = await this.prisma.order.updateMany({
      where: { id: order.id, status: 1 },
      data: {
        status: 2, payTime: new Date(), payTradeNo: tradeNo, paidAmount: order.finalAmount, payMethod,
        pickupCode,
      },
    });
    if (r.count !== 1) {
      // 抢不到：可能已被并发重投处理；也可能是上一次尝试把状态翻过去了、流水却没写成 ——
      // 后者要补流水。只在「这张单确实由本次这笔款激活」时才补，
      // 否则会给「用余额付掉的那张大单」误记一条微信回调流水。
      const cur = await this.prisma.order.findUnique({
        where: { id: order.id },
        select: { status: true, payTradeNo: true },
      });
      if (cur?.status === 2 && cur.payTradeNo === tradeNo) await this.writeGroupPaidLogOnce(order.id);
      return;
    }
    // 刚抢到状态翻转，流水必然还没写 → 直接写（省一次查询）
    await this.prisma.orderStatusLog.create({
      data: { orderId: order.id, fromStatus: 1, toStatus: 2, operatorType: 1, note: 'wx-callback-group' },
    });
    try {
      await this.membership.onOrderPaid(order.id);
    } catch (e: any) {
      logger.error({ orderId: order.id, err: e?.message || e }, 'member.onOrderPaid group');
    }
    // 组支付成功也要有“支付成功”通知（单笔/余额组都有；旧组回调漏了）
    this.queue.enqueueNotify({ type: 'order-paid', orderId: order.id });
  }

  /** 3 次重试；失败抛给调用方（回调回 500 / 告警，定时任务下轮再跑）。 */
  private async activateGroupSubWithRetry(order: any, tradeNo: string | null, payMethod = 1): Promise<void> {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await this.activateGroupSub(order, tradeNo, payMethod);
        return;
      } catch (e: any) {
        logger.error({ orderId: order.id, attempt, err: e?.message || e }, 'wx-group order-activate');
        if (attempt < 3) await new Promise((r) => setTimeout(r, 200 * attempt));
      }
    }
    throw new Error(`group sub ${order.id} activation failed`);
  }

  /** 定时补跑：已付款（微信）但仍有待付子单的组，补激活。
   *  覆盖「回调 3 次重试全失败 + 微信不再重投」的极端场景，避免子单永久卡待付款。 */
  async retryPendingGroupSubs(limit = 20): Promise<number> {
    const groups = await this.prisma.orderGroup.findMany({
      where: {
        status: 2,
        // 微信组（payMethod=1，须有 tradeNo）+ 0 元组（payMethod=0，tradeNo 本就为空）：两类都要能补激活，旧口径只扫 1 会把 0 元组永久漏掉
        OR: [
          { payMethod: 1, payTradeNo: { not: null } },
          { payMethod: 0 },
        ],
        orders: { some: { status: 1, deletedAt: null } },
      },
      select: { id: true, groupNo: true, payTradeNo: true, payMethod: true },
      take: limit,
    });
    let activated = 0;
    for (const g of groups) {
      const pending = await this.prisma.order.findMany({
        where: { groupId: g.id, status: 1, deletedAt: null },
      });
      for (const order of pending) {
        try {
          await this.activateGroupSubWithRetry(order, g.payTradeNo ?? null, g.payMethod ?? 1);
          activated += 1;
        } catch (e: any) {
          logger.error({ groupId: g.id, orderId: order.id, err: e?.message || e }, 'wx-group scheduled activation failed');
          void sendAlert(
            '组合单子单补激活失败',
            `组合单 ${g.groupNo}：子单 ${order.id} 仍未激活成功，请人工核对`,
          ).catch((): void => undefined);
        }
      }
    }
    return activated;
  }

  /** 定时补跑：充值回调丢失时主动查单补账。只查 5 分钟前 ~ 24 小时内的待付充值单。 */
  async reconcilePendingRecharges(limit = 50): Promise<number> {
    const now = Date.now();
    const list = await this.prisma.rechargeOrder.findMany({
      where: {
        status: 1,
        createdAt: { gte: new Date(now - 24 * 3600_000), lt: new Date(now - 5 * 60_000) },
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: { rechargeNo: true },
    });
    let settled = 0;
    for (const rc of list) {
      try {
        const r = await this.queryAndSettle(rc.rechargeNo);
        if (r === 'settled') settled += 1;
      } catch (e: any) {
        logger.error({ rechargeNo: rc.rechargeNo, err: e?.message || e }, 'recharge reconcile failed');
      }
    }
    return settled;
  }

  private async handleWxRechargeCallback(
    rechargeNo: string,
    tradeNo: string,
    totalFee: number,
  ): Promise<{ ok: boolean; message: string }> {
    const svc = this.prisma;
    const fail = (message: string) => ({ ok: false, message });
    const ok = { ok: true, message: 'OK' };
    const rc = await svc.rechargeOrder.findUnique({ where: { rechargeNo } });
    if (!rc) return fail('recharge not found');
    if (Number(totalFee) !== rc.amount) {
      logger.error({ rechargeId: rc.id, rechargeNo, totalFee, expected: rc.amount }, 'wx-recharge amount mismatch');
      void this.alertAmountMismatchOnce(tradeNo, '充值单', rechargeNo, totalFee, rc.amount);
      return fail('amount mismatch');
    }
    if (rc.status !== 1) return ok;
    try {
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const claimed = await tx.rechargeOrder.updateMany({
          where: { rechargeNo, status: 1 },
          data: { status: 2, payTime: new Date(), payTradeNo: tradeNo },
        });
        if (claimed.count !== 1) return;
        await tx.user.update({ where: { id: rc.userId }, data: { balance: { increment: rc.amount } } });
        // 会员：单笔充值达门槛即升为会员（永久），并在同一事务里发首杯 + 给邀请人发老带新杯
        await this.membership.unlockMembership(tx, rc.userId, rc.amount);
        await tx.balanceLog.create({
          data: {
            userId: rc.userId, amount: rc.amount, type: MEMBER.BALANCE_RECHARGE, orderId: null, operatorId: null,
            remark: `在线充值 ${(rc.amount / 100).toFixed(0)} 元`,
          },
        });
      });
      return ok;
    } catch (e: any) {
      logger.error({ rechargeNo, err: e?.message || e }, 'recharge credit failed, will retry');
      return fail('credit failed');
    }
  }

  /** 组收到付款但已取消/无法完整交付：小店不做退款功能，只落账 + 提醒店主人工核对。
   *  幂等：payTradeNo:null 门闩只落一次账，提醒另有 statusLog 标记去重。 */
  private async journalCancelledGroupPaid(svc: any, g: any, tradeNo: string) {
    await this.journalUnexpectedPaymentGroup(svc, g, tradeNo, '组合单已取消仍收到付款');
  }


  // JSAPI 签名：用 jsapi_ticket + url 按微信规范算 sha1，ticket 缓存到 Redis（有效期 2 小时）
  async jsapiConfig(url: string) {
    // URL 白名单：@Public 接口的 url 客户端可控，不校验会被拿去给别站生成 JSAPI 签名。
    // 允许：本站 notify 域名 + CORS_ORIGIN 白名单里的站点。
    const s = String(url || '');
    const allowed = new Set<string>();
    const notify = process.env.WX_NOTIFY_URL;
    if (notify) {
      try { allowed.add(new URL(notify).origin); } catch { logger.debug({ notify }, 'callback-origin parse skipped'); }
    }
    for (const o of (process.env.CORS_ORIGIN || '').split(',').map((x) => x.trim()).filter(Boolean)) {
      try { allowed.add(new URL(o.startsWith('http') ? o : `https://${o}`).origin); } catch { logger.debug({ origin: o }, 'callback-origin parse skipped'); }
    }
    let origin = '';
    try { origin = new URL(s).origin; } catch { logger.debug({ referer: s }, 'referer parse skipped'); }
    if (!origin || !allowed.has(origin)) throw new BizError(ErrorCode.VALIDATION_ERROR, '不支持的页面域名');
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
      { timeout: 8000 }, // 外呼必须设超时：axios 默认永不超时，微信卡住会把支付请求无限挂起并穿透幂等锁
    );
    if (data.errcode !== 0) throw new BizError(ErrorCode.WX_PAY_FAILED);
    await this.redis.set('wx:jsapi_ticket', data.ticket, 7000);
    return data.ticket as string;
  }

  async createJsapiOrder(orderId: number, openid: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) throw new BizError(ErrorCode.VALIDATION_ERROR, '订单不存在');
    return this.createJsapiByNo(order.orderNo, order.finalAmount, openid);
  }

  async createJsapiRecharge(rechargeNo: string, amount: number, openid: string) {
    return this.createJsapiByNo(rechargeNo, amount, openid);
  }

  /** 合并支付组：微信只认组号一次付，回调按组激活组内全部订单 */
  async createJsapiGroup(groupId: number, openid: string) {
    const g = await this.prisma.orderGroup.findUnique({
      where: { id: groupId },
      include: { orders: { where: { deletedAt: null } } },
    });
    if (!g) throw new BizError(ErrorCode.VALIDATION_ERROR, '合并单不存在');
    if (g.status !== 1) throw new BizError(ErrorCode.VALIDATION_ERROR, '合并单状态错误');
    return this.createJsapiByNo(g.groupNo, g.finalAmount, openid);
  }

  // 统一拼 JSAPI 预支付（order/group 通用），out_trade_no 唯一即可
  private async createJsapiByNo(outTradeNo: string, totalFee: number, openid: string) {
    // V3：JSON 请求体 + RSA 签名。签名是对这份原始 body 算的，故先序列化成字符串再发。
    const urlPath = '/v3/pay/transactions/jsapi';
    const body = JSON.stringify({
      appid: process.env.WX_APPID,
      mchid: this.getMchId(),
      description: `23COFFEE-${outTradeNo}`,
      out_trade_no: outTradeNo,
      notify_url: process.env.WX_NOTIFY_URL,
      amount: { total: totalFee, currency: 'CNY' },
      payer: { openid },
    });
    let prepayId = '';
    try {
      const { data } = await axios.post((process.env.WECHAT_PAY_API || '') + urlPath, body, {
        headers: {
          Authorization: wxpayV3.buildAuthorization('POST', urlPath, body),
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': '23coffee-backend/1.0',
        },
        timeout: 8000, // 同上：JSAPI 下单外呼设超时，别无限挂起（关单/查单已是 8s）
      });
      prepayId = data?.prepay_id || '';
    } catch (e: any) {
      // V3 失败返回 4xx/5xx + {code,message}：证书配错、签名算错都会在这里暴露，务必留日志
      logger.error({ outTradeNo, err: e?.response?.data || e?.message || e }, 'wxpay v3 jsapi');
      throw new BizError(ErrorCode.WX_PAY_FAILED);
    }
    if (!prepayId) throw new BizError(ErrorCode.PAYMENT_FAILED);
    // 组装小程序 wx.requestPayment 的调起参数（package=prepay_id=xxx，并对其二次签名）。
    // signType 由 MD5 改 RSA；小程序端是 `p.signType` 透传，所以那边不用动。
    const timeStamp = String(Math.floor(Date.now() / 1000));
    const nonceStr = crypto.randomBytes(16).toString('hex');
    const packageStr = `prepay_id=${prepayId}`;
    const payParams: any = {
      appId: process.env.WX_APPID,
      timeStamp,
      nonceStr,
      package: packageStr,
      signType: 'RSA',
    };
    payParams.paySign = wxpayV3.signPayParams(process.env.WX_APPID || '', timeStamp, nonceStr, packageStr);
    return { prepayId, payParams };
  }

  /** 关微信预支付单。paid=已付不能本地取消；其余都允许取消本地单。
   *  skip=接口异常（不可信，调用方不应据此取消）；absent/closed/未配置=可安全取消。 */
  async closeWxOrder(orderNo: string): Promise<'closed' | 'paid' | 'absent' | 'skip'> {
    const apiBase = process.env.WECHAT_PAY_API || '';
    // 未配置支付（开发环境）：无预支付单可关，本地直接取消是安全的
    if (!apiBase || !wxpayV3.isWxPayV3Configured()) return 'absent';
    const urlPath = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(orderNo)}/close`;
    const body = JSON.stringify({ mchid: this.getMchId() });
    try {
      // V3 关单成功返回 HTTP 204（无 body），axios 不会抛错
      await axios.post(apiBase + urlPath, body, {
        headers: {
          Authorization: wxpayV3.buildAuthorization('POST', urlPath, body),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        timeout: 8000,
      });
      return 'closed';
    } catch (e: any) {
      // 失败是 4xx/5xx + {code,message}。注意 V3 错误码与 V2 不同名（多了下划线）
      const code = String(e?.response?.data?.code || '');
      if (code === 'ORDERPAID') return 'paid';
      if (code === 'ORDER_CLOSED') return 'closed';
      if (code === 'ORDER_NOT_EXIST') return 'absent';
      // 网络/接口异常：不可信。返回 skip，调用方应拒绝本地取消，避免“钱付进来、单已取消”
      return 'skip';
    }
  }

  /**
   * 主动查单：GET /v3/pay/transactions/out-trade-no/{out_trade_no}?mchid=…
   * 返回微信的交易对象（含 trade_state / transaction_id / amount.total）；查不到或异常返回 null。
   *
   * 单独摄成一个方法是可以测：测试环境没有商户证书，真实 HTTP 只能由用例替换本方法
   * （见 e2e 的 jest.spyOn(payment, 'queryWxOrder')），而上层的补账逻辑仍跑真实代码。
   */
  async queryWxOrder(orderNo: string): Promise<any | null> {
    const apiBase = process.env.WECHAT_PAY_API || '';
    if (!apiBase || !wxpayV3.isWxPayV3Configured()) return null;
    // 签名用的 urlPath 必须带 query（V3 规范），所以拼串与发请求必须用同一个值
    const urlPath = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(orderNo)}?mchid=${this.getMchId()}`;
    try {
      const res = await axios.get(apiBase + urlPath, {
        headers: {
          Authorization: wxpayV3.buildAuthorization('GET', urlPath, ''),
          Accept: 'application/json',
        },
        timeout: 8000,
      });
      return res.data || null;
    } catch (e: any) {
      logger.warn({ orderNo, err: e?.response?.data?.code || e?.message }, 'wx-query failed');
      return null;
    }
  }

  /**
   * P0-2：查一次单，把已经付掉的钱补入账。
   *
   * 为什么需要：微信回调可能彻底丢失（网络抖动、本服务当时不可用、微信重试窗口耗尽）。
   * 丢了之后本地不留任何痕迹——paymentTransaction 里根本没那笔款，所以每日对账结构上发现不了；
   * 而超时取消任务撞见 ORDERPAID 会拒绝取消、然后什么都不做，于是这张单每 2 分钟撞一次、
   * 永不收敛也永不激活：顾客钱付了、订单永远卡在「待付款」。
   *
   * 复用 settleWxTransaction：金额比对、状态门闩、流水幂等、“取消后晚到的钱只落账不自动退”
   * 全部与回调用同一份代码，不会出现两条路径校验口径分叉。
   */
  async queryAndSettle(orderNo: string): Promise<'settled' | 'not-paid' | 'unknown'> {
    const txn = await this.queryWxOrder(orderNo);
    if (!txn) return 'unknown';
    if (txn.trade_state !== 'SUCCESS') return 'not-paid';
    const r = await this.settleWxTransaction(txn);
    if (r.status !== 200) {
      // 查到 SUCCESS 却没入得账（金额不符/单不存在等）：这是真异常，必须留痕让人去看
      logger.error({ orderNo, wxCode: r.body?.code, wxMsg: r.body?.message }, 'wx-query settle rejected');
      return 'unknown';
    }
    logger.info({ orderNo, tradeNo: txn.transaction_id }, 'wx-query settled (callback was lost)');
    return 'settled';
  }


  /** 已付款单补流水。tradeNo 已在则什么都不做。失败抛出，调用方回非 2xx 让微信重试。 */
  private async repairPaidLedger(row: {
    orderId: number;
    userId: number;
    amount: number;
    tradeNo: string;
    note: string;
  }) {
    const existing = await this.prisma.paymentTransaction.findUnique({ where: { tradeNo: row.tradeNo } });
    if (existing) return;
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const again = await tx.paymentTransaction.findUnique({ where: { tradeNo: row.tradeNo } });
      if (again) return;
      await this.writePaidLedger(tx, row);
    });
  }

  private async writePaidLedger(
    tx: Prisma.TransactionClient,
    row: { orderId: number; userId: number; amount: number; tradeNo: string; note: string },
  ) {
    const log = await tx.orderStatusLog.findFirst({
      where: { orderId: row.orderId, toStatus: 2, note: row.note },
      select: { id: true },
    });
    if (!log) {
      await tx.orderStatusLog.create({
        data: { orderId: row.orderId, fromStatus: 1, toStatus: 2, operatorType: 1, note: row.note },
      });
    }
    await tx.paymentTransaction.upsert({
      where: { tradeNo: row.tradeNo },
      create: {
        orderId: row.orderId,
        userId: row.userId,
        type: 1,
        amount: row.amount,
        tradeNo: row.tradeNo,
        status: 2,
        finishedAt: new Date(),
      },
      update: { status: 2, finishedAt: new Date() },
    });
  }

  /** 组已记上这笔微信单号、但流水缺失时补写。没有子单可挂就抛错，不要回成功。 */
  private async repairGroupPaidLedger(g: { id: number; userId: number; finalAmount: number | null }, tradeNo: string) {
    const existing = await this.prisma.paymentTransaction.findUnique({ where: { tradeNo } });
    if (existing) return;
    const sub = await this.prisma.order.findFirst({
      where: { groupId: g.id },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    if (!sub) throw new Error('group has no sub-order for ledger');
    await this.prisma.paymentTransaction.upsert({
      where: { tradeNo },
      create: {
        orderId: sub.id,
        userId: g.userId,
        type: 1,
        amount: g.finalAmount ?? 0,
        tradeNo,
        status: 2,
        finishedAt: new Date(),
      },
      update: { status: 2, finishedAt: new Date() },
    });
  }

  /** 异常到账（订单已取消/已付清后又收到微信付款）：小店不做退款功能。
   *  款项如实落账（paymentTransaction），并在订单从未支付过时补记支付事实（营收才看得见）；
   *  只提醒店主「异常到账，请人工核对」，不创建任何退款记录、不做任何退款动作。
   *  幂等：流水按 tradeNo 去重、提醒按 statusLog 标记（payment-exception-alert）去重。 */
  async journalUnexpectedPayment(order: any, tradeNo: string, amountCents: number, reason: string) {
    const svc = this.prisma;
    await svc.paymentTransaction.upsert({
      where: { tradeNo },
      create: { orderId: order.id, userId: order.userId, type: 1, amount: amountCents, tradeNo, status: 2, finishedAt: new Date() },
      update: { status: 2, finishedAt: new Date() },
    });
    // 单从未支付过（晚到场景订单未带任何支付信息）→ 补记支付事实，让营收统计看得见这笔钱。
    // 组子单例外：子单的支付事实归组（OrderGroup.status / payTradeNo 是唯一状态源），
    // 单独给子单写上「已付」，会让组仍待付而子单看起来已付，金额与状态分叉。只记流水 + 提醒。
    if (!order.groupId && !order.payTradeNo && !order.payTime) {
      await svc.order.updateMany({
        where: { id: order.id, payTradeNo: null },
        // payTime/payMethod 是收入统计的入账依据：晚到款不写就永远漏在营收外（payMethod=1 微信）。
        // 已有 payTime（曾付清/现金单撤销后又到账）说明历史支付事实在，整条都不改写。
        data: { payTradeNo: tradeNo, paidAmount: amountCents, payTime: new Date(), payMethod: 1 },
      });
    }
    await this.remindUnexpectedPayment('order', order, amountCents, reason);
  }

  /** 组合单：组已取消/无法完整交付却收到付款 → 落账并提醒店主核对（不做退款）。幂等同上。 */
  async journalUnexpectedPaymentGroup(svc: any, g: any, tradeNo: string, reason: string) {
    const subs = await svc.order.findMany({
      where: { groupId: g.id },
      orderBy: { id: 'asc' },
      select: { id: true, finalAmount: true, payTime: true, payTradeNo: true },
    });
    const sub = subs[0];
    if (!sub) return; // 理论不会发生（组必有子单）；无载体则不记流水，避免 FK 报错
    await svc.paymentTransaction.upsert({
      where: { tradeNo },
      create: { orderId: sub.id, userId: g.userId, type: 1, amount: g.finalAmount ?? 0, tradeNo, status: 2, finishedAt: new Date() },
      update: { status: 2, finishedAt: new Date() },
    });
    if (!g.payTradeNo) {
      await svc.orderGroup.updateMany({
        where: { id: g.id, payTradeNo: null },
        data: { status: 10, payTime: new Date(), payTradeNo: tradeNo, paidAmount: g.finalAmount ?? 0, payMethod: 1 },
      });
      // 营收/流水按子单（status + payTime）统计，组头补了支付事实，子单也必须补，否则这笔钱在账上仍不可见。
      // 只补“从没付过”的子单（无单号且无支付时间）：已单独付过/现金付过的子单保留原支付事实，不拿整组支付覆盖。
      const now = new Date();
      for (const s of subs) {
        if (s.payTradeNo || s.payTime) continue;
        await svc.order.updateMany({
          where: { id: s.id, payTradeNo: null },
          data: { payTime: now, payTradeNo: tradeNo, paidAmount: s.finalAmount ?? 0, payMethod: 1 },
        });
      }
    }
    await this.remindUnexpectedPayment('group', g, g.finalAmount ?? 0, reason);
  }

  /**
   * 金额不匹配告警（去重版）：同一笔交易 24 小时内只推一次。
   * 为什么必须去重：回调与主动查单共用 settle 路径——不匹配的订单永远卡在待付款 status=1，
   * 超时任务每 2 分钟重查一次、充值单每 5 分钟重查一次，无去重就是分钟级无限轰炸企微，
   * 店主最终只能把机器人静音（告警通道自毁）。Redis 故障时放行发送：宁可重复也不漏。
   */
  private async alertAmountMismatchOnce(tradeNo: string, kindLabel: string, refNo: string, totalFee: number, expected: number) {
    const key = `pay:amount-mismatch:${tradeNo || refNo}`;
    try {
      const claimed = await this.redis.raw.set(key, '1', 'EX', 24 * 60 * 60, 'NX');
      if (claimed !== 'OK') {
        logger.warn({ refNo, tradeNo }, 'wx amount mismatch alert deduped (already sent within 24h)');
        return;
      }
    } catch {
      // Redis 不可用：不阻断告警本身
    }
    void sendAlert(
      '支付金额不匹配',
      `${kindLabel} ${refNo} 回调金额 ¥${(Number(totalFee) / 100).toFixed(2)} 与应付 ¥${(Number(expected) / 100).toFixed(2)} 不一致，已拒收入账。若微信侧已真实扣款，请到商户平台核对并人工退款`,
    ).catch(() => {});
  }

  /** 打「异常到账」提醒给店主。幂等：statusLog 标记（回调重放/定时告警都不重复打扰）。 */
  private async remindUnexpectedPayment(kind: 'order' | 'group', ref: any, amountCents: number, reason: string) {
    const svc = this.prisma;
    const flag = 'payment-exception-alert';
    // 单订单挂自己；组合单挂组内第一子单（statusLog 只挂在 order 上）
    const orderId = kind === 'order' ? ref.id : (await svc.order.findFirst({ where: { groupId: ref.id }, orderBy: { id: 'asc' }, select: { id: true } }))?.id;
    if (!orderId) return;
    const exists = await svc.orderStatusLog.findFirst({ where: { orderId, note: flag } });
    if (exists) return;
    // 顺序：先 await webhook（alert.ts 自带 3s 超时、永不抛错）再落旗标。
    // 已付清订单被重放回调时第二次直接 return，不反复轰炸；
    // 进程在发送途中退出时旗标还没落，下次重播会补发（比先落旗标再 fire-and-forget 的 at-most-once 窗口小）。
    // webhook 配置了但发送失败（企微抖动）时本次仍落旗标——站内信是主出口且不重复，webhook 至多丢一次。
    // P1-5：站内信之外再加一条企业微信 webhook——店主不打开后台也能收到（DB 挂了告警不至于一起盲）。
    const refNo = kind === 'order' ? ref.orderNo : ref.groupNo;
    await sendAlert(
      '异常到账',
      `${kind === 'order' ? '订单' : '组合单'} ${refNo}：${reason}，金额 ¥${(Number(amountCents) / 100).toFixed(2)}，钱已真实到账，请人工核对（系统不做退款）`,
    ).catch(() => false);
    await svc.orderStatusLog.create({
      data: { orderId, fromStatus: Number(ref.status ?? 0), toStatus: Number(ref.status ?? 0), operatorType: 1, note: flag },
    });
    try {
      const keeper = await svc.user.findFirst({ where: { role: 2 }, select: { id: true } });
      if (keeper) {
        await svc.notification.create({
          data: {
            userId: keeper.id, type: 3, title: '异常到账',
            content: `${kind === 'order' ? `订单 ${ref.orderNo}` : `组合单 ${ref.groupNo}`}：${reason} ¥${(Number(amountCents) / 100).toFixed(2)}，钱已真实到账，请人工核对（系统不做退款）`,
            link: '/orders',
          },
        });
      }
    } catch (e: any) {
      logger.error({ kind, id: ref.id, err: e?.message || e }, 'payment-exception-alert notify');
    }
  }

}