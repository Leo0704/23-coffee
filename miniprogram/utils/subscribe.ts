import { api } from '../services/api';
import { logWarn } from './log';

/**
 * 订阅消息模板 ID 缓存。
 *
 * 为什么必须预取：`wx.requestSubscribeMessage` 要求**在用户点击的同步执行栈里**调用，
 * 前面一旦有 await（哪怕只是取模板 ID 的网络请求），微信就报
 * `requestSubscribeMessage:fail can only be invoked by user TAP gesture`，弹窗永远不出现。
 * 此前 askSubscribe 内部先 await 取模板，于是下单/支付时的授权弹窗一次都没弹出过
 * （失败还被 catch 吞成一行日志），顾客永远收不到模板消息。
 *
 * 现在拆成两步：页面 onLoad 调 prefetchSubscribeTemplates() 把 ID 取好；
 * askSubscribe() 只做同步调用。
 */
let cachedTmplIds: string[] = [];
let inflight: Promise<void> | null = null;

/** 页面 onLoad 调用：提前取回模板 ID（失败只记日志，不影响页面） */
export function prefetchSubscribeTemplates(): Promise<void> {
  if (cachedTmplIds.length) return Promise.resolve();
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const t: any = await api.getSubscribeTemplates();
      cachedTmplIds = ((t?.tmplIds || []) as string[]).filter(Boolean);
    } catch (e) {
      logWarn('subscribe', '订阅模板 ID 预取失败', e);
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/**
 * 在用户点击后调用：向微信申请订阅消息授权。
 *
 * 本函数体内**不能出现 await**（微信要求同步栈内调用）：模板 ID 未预取到就直接跳过，
 * 不做"先取 ID 再弹窗"——那样必然被微信拒绝。
 */
export function askSubscribe(): Promise<void> {
  const tmplIds = cachedTmplIds.filter(Boolean);
  if (!tmplIds.length) {
    logWarn('subscribe', '模板 ID 未预取到，跳过订阅授权（请确认页面 onLoad 调了 prefetchSubscribeTemplates）');
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    wx.requestSubscribeMessage({
      tmplIds,
      complete: () => resolve(),
      fail: (err: any) => {
        // 用户点「拒绝」也走这里，属正常；留痕便于区分「没配模板」与「接口报错」
        logWarn('subscribe', '订阅授权未成功（用户拒绝或接口报错）', err);
        resolve();
      },
    });
  });
}
