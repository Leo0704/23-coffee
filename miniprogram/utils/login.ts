/**
 * 登录流程统一收口（综合评估报告阶段三-15：4 份近似拷贝 → 1 份实现）。
 *
 * 此前 member/profile/lottery/redeem 四个页面各写一遍
 * 「wx.login → api.wxLogin → app.setLogin → toast → 失败弹调试登录」，
 * 改一处必漏三处。本文件是唯一实现；页面只传差异回调。
 *
 * 两段式差异通过 hooks 承接：
 *   - succeed(page, data)：各页登录成功后的页面状态刷新（必备）
 *   - allowDev：是否提供调试登录兜底（lottery 未接，保持原行为）
 *   - devLogin：调试登录实现（各页的 onDevLogin 传进来）
 */
import { isLocalDev } from '../config';
// 注意：这里必须用「命名导入」拿到 api 对象。写成 `import * as api` 拿到的是**模块对象**
// （模块顶层只导出 isAuthError / request / api 三个），此时 api.wxLogin 是 undefined，
// 调用会直接抛 TypeError —— 而 performLogin 是 profile / member / redeem / lottery
// 四个页面唯一的登录入口，等于全体顾客登不进来。这条是跑 miniprogram 的 tsc 才发现的：
// 小程序不进 CI 类型检查，所以 tsc 报的 TS2339 一直没人看见。
import { api } from '../services/api';
import { logWarn } from './log';

interface LoginDeps {
  app: { setLogin(token: string, userInfo: any): void };
  /** 登录成功后的页面态刷新（setData/加载数据等） */
  succeed: () => void;
  /** 调试登录实现（页面上的 onDevLogin）；不传则失败只 toast */
  devLogin?: () => void | Promise<void>;
  /** 成功提示文案；默认「欢迎回来/欢迎加入」按 isNewUser 区分 */
  toast?: string;
}

/** 弹「调试登录」确认框（仅本地开发） */
function offerDevLogin(deps: LoginDeps) {
  if (!isLocalDev || !deps.devLogin) {
    return;
  }
  wx.showModal({
    title: '微信登录不可用',
    content: '本地调试未配置微信密钥，是否用"调试账号"进入？（仅本地环境可用）',
    confirmText: '调试登录',
    success: (r: any) => { if (r.confirm) void deps.devLogin!(); },
  });
}

/**
 * 微信登录主流程。页面 onLogin 直接调它，不再自己写 wx.login。
 * @example
 *   onLogin() { return performLogin({ app, succeed: () => this.setData({...}), devLogin: () => this.onDevLogin() }); }
 */
export function performLogin(deps: LoginDeps): void {
  wx.login({
    success: async (res: any) => {
      if (!res.code) return;
      try {
        const invite = wx.getStorageSync('pendingInvite') || undefined;
        const data: any = await api.wxLogin(res.code, invite);
        if (invite) wx.removeStorageSync('pendingInvite');
        deps.app.setLogin(data.token, data.userInfo);
        deps.succeed();
        wx.showToast({ title: deps.toast || (data.isNewUser ? '欢迎加入' : '欢迎回来'), icon: 'none' });
      } catch (e) {
        wx.showToast({ title: '登录失败', icon: 'none' });
        // 微信登录失败是预期内分支（本地缺 Secret 时必现），留排查线索即可
        logWarn('login', '微信登录失败', e);
        offerDevLogin(deps);
      }
    },
    fail: () => {
      if (isLocalDev && deps.devLogin) {
        offerDevLogin(deps);
      } else {
        wx.showToast({ title: '登录失败，请重试', icon: 'none' });
      }
    },
  });
}

/**
 * 登录守卫（阶段三-15：6 个页面各写一遍「未登录 → 跳登录/我的」 → 收口到这里）。
 * 返回 true = 已登录可继续；false = 未登录已引导，调用方直接 return。
 * @example
 *   onBuy() { if (!ensureLogin(this.data.isLogin, '/pages/order/preview')) return; ... }
 */
export function ensureLogin(isLoggedIn: boolean, fallbackUrl = '/pages/member/member'): boolean {
  if (isLoggedIn) return true;
  wx.showToast({ title: '请先登录', icon: 'none' });
  wx.navigateTo({ url: fallbackUrl });
  return false;
}
