import { api } from '../services/api';
import { logWarn } from './log';

/** 在用户点击后调用：向微信申请订阅消息授权。未配置模板 ID 时什么都不做。 */
export async function askSubscribe() {
  try {
    const t: any = await api.getSubscribeTemplates();
    const tmplIds = (t?.tmplIds || []).filter(Boolean);
    if (!tmplIds.length) return;
    await new Promise<void>((resolve) => {
      wx.requestSubscribeMessage({
        tmplIds,
        complete: () => resolve(),
      });
    });
  } catch (e) {
    // 订阅授权失败不影响主流程（用户可能直接点了「拒绝」），但留痕便于区分「没配模板」与「接口挂了」
    logWarn('subscribe', '订阅消息授权流程异常', e);
  }
}
