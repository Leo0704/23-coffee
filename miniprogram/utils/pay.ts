/**
 * 微信支付统一入口。
 *
 * 为什么要有它：`wx.requestPayment` 原先在 5 个页面各写一遍
 * （member / order·preview / order·result / order·detail / order·group），
 * 参数默认值、空参数守卫、取消与失败的文案、busy 状态回收各不相同——改一处要改五处。
 *
 * 这里统一处理两个容易踩的点：
 *   1. **`signType` 默认 `RSA`**：后端已从 V2 的 MD5 迁到 APIv3，现在下发的是 RSA；
 *      留这个默认值只是兜底，真实取值仍以后端下发的为准。
 *   2. **「用户取消」≠「支付失败」**：`errMsg` 含 `cancel` 的属于用户主动放弃，
 *      不该报错或弹「失败」；但**各页面对此的处理确实不同**（例如充值页不管成功取消都要轮询，
 *      因为可能已扣款只是响应丢失），所以这里不替调用方做决定，只把 `cancelled` 标志传出去。
 */
import { logWarn } from './log';

export interface WxPayParams {
  timeStamp: string;
  nonceStr: string;
  package: string;
  // 只能用微信支付官方支持的三值：V3 是 RSA，V2 是 MD5
  signType?: 'RSA' | 'MD5' | 'HMAC-SHA256';
  paySign: string;
}

export interface PayHandlers {
  /** 用户在微信侧确认支付。注意：这只是**用户侧**确认，最终状态以后端回调为准。 */
  onSuccess?: () => void;
  /**
   * 未成功（含用户取消与真实失败）。
   * @param err       微信返回的错误对象
   * @param cancelled 是否用户主动取消（errMsg 含 cancel）
   */
  onFail?: (err: any, cancelled: boolean) => void;
  /** 无论哪种结果都会执行，通常用于回收 busy / 按钮禁用状态 */
  onFinally?: () => void;
}

/**
 * 调起微信支付。
 *
 * @returns 是否成功调起。**返回 false 表示支付参数缺失**（后端没下发 payParams），
 *          此时不会触发任何回调，由调用方决定提示什么、以及把用户带到哪里
 *          （通常是「请在订单里继续付」）。
 */
export function wxPay(p: WxPayParams | null | undefined, handlers: PayHandlers = {}): boolean {
  const { onSuccess, onFail, onFinally } = handlers;

  // 参数守卫：后端没下发 payParams 时不要去调 requestPayment（那会直接 fail 且报错难懂）
  if (!p || !p.package || !p.paySign) {
    logWarn('pay', '支付参数缺失，未调起支付', p);
    return false;
  }

  wx.requestPayment({
    timeStamp: p.timeStamp,
    nonceStr: p.nonceStr,
    package: p.package,
    signType: p.signType || 'RSA',
    paySign: p.paySign,
    success: () => {
      onSuccess && onSuccess();
    },
    fail: (err: any) => {
      const cancelled = String(err?.errMsg || '').indexOf('cancel') >= 0;
      if (!cancelled) logWarn('pay', '支付失败', err);
      onFail && onFail(err, cancelled);
    },
    complete: () => {
      onFinally && onFinally();
    },
  });
  return true;
}

/**
 * 支付后轮询：微信的支付结果回调是**异步**的，用户看到「支付成功」时后端可能还没记上账。
 * 轮询几次直到 `check()` 返回 true，避免出现「已扣款却仍显示待付款 / 还能再付一次」。
 *
 * @param check   返回 true 表示后端已确认（如订单状态已非待付款、充值记录已入账）
 * @param onConfirmed 后端确认时的回调（刷新页面 / 提示成功）
 * @param onGiveUp 超过 maxTries 仍未确认时的回调（通常提示「支付结果确认中」并刷新页面）
 */
export function pollAfterPay(
  check: () => Promise<boolean>,
  opts: { maxTries?: number; intervalMs?: number; onConfirmed?: () => void; onGiveUp?: () => void } = {},
): { cancel: () => void } {
  const maxTries = opts.maxTries ?? 8;
  const intervalMs = opts.intervalMs ?? 1000;
  let tried = 0;
  let cancelled = false; // 页面销毁后停止轮询（报告 P2-10：定时器页面销毁后仍回调）
  const tick = () => {
    if (cancelled) return;
    tried += 1;
    check()
      .then((done) => {
        if (cancelled) return;
        if (done) {
          opts.onConfirmed && opts.onConfirmed();
          return;
        }
        if (tried < maxTries) setTimeout(tick, intervalMs);
        else opts.onGiveUp && opts.onGiveUp();
      })
      .catch(() => {
        // 查询本身失败也继续重试——支付结果不能仅凭一次查询失败就判定
        if (!cancelled && tried < maxTries) setTimeout(tick, intervalMs);
        else if (!cancelled) opts.onGiveUp && opts.onGiveUp();
      });
  };
  tick();
  return { cancel: () => { cancelled = true; } };
}
