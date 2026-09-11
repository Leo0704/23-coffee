/**
 * 隐私协议授权（微信 2023-10-17 起强制启用，见《小程序隐私协议开发指南》）
 *
 * 背景：调用 getLocation / chooseLocation 等隐私接口前，微信要求用户已同意
 * 《小程序用户隐私保护指引》。基础库 2.32.3+ 提供两个能力：
 *   - wx.getPrivacySetting       查询是否还有待同意的隐私政策
 *   - wx.requirePrivacyAuthorize 模拟一次隐私接口调用 → 触发隐私弹窗
 * 若开发者未注册 wx.onNeedPrivacyAuthorization，微信会自行弹出官方弹窗，
 * 因此这里不重复造弹窗，只负责「先确保已授权，再调隐私接口」。
 *
 * 真正的坑在错误码：未在 mp 后台声明隐私类型时报 errno 112，
 * 和「用户还没同意」完全是两回事，混在一起会给出误导性的提示。
 */

// 微信隐私类错误码（官方文档「五、常见错误说明」）
// 112：后台未声明该隐私类型 —— 开发配置问题，用户侧无解
// 103：用户在耦合弹窗中拒绝
// 104：用户未同意隐私协议
export const PRIVACY_ERRNO = {
  NOT_DECLARED: 112,
  REJECT_COUPLED: 103,
  REJECT: 104,
} as const;

/** 是否属于隐私协议类错误（区别于系统权限、网络、用户取消） */
export function isPrivacyError(err: any): boolean {
  const errno = Number(err && err.errno);
  if (errno === PRIVACY_ERRNO.NOT_DECLARED || errno === PRIVACY_ERRNO.REJECT_COUPLED || errno === PRIVACY_ERRNO.REJECT) {
    return true;
  }
  // 低版本基础库不带 errno，只能靠文案兜底
  return /privacy|隐私/i.test(String((err && err.errMsg) || ''));
}

/**
 * 隐私错误 → 给用户看得懂的提示。
 * 返回 null 表示不是隐私问题，调用方应继续原有逻辑（如引导开系统定位权限）。
 */
export function privacyErrorToast(err: any): string | null {
  const errno = Number(err && err.errno);
  // 112 是自己没在后台声明，用户点什么都没用——别说「请同意隐私协议」误导他
  if (errno === PRIVACY_ERRNO.NOT_DECLARED) return '位置功能暂不可用，请联系客服';
  if (errno === PRIVACY_ERRNO.REJECT_COUPLED || errno === PRIVACY_ERRNO.REJECT) {
    return '需同意隐私协议才能使用定位';
  }
  if (/privacy|隐私/i.test(String((err && err.errMsg) || ''))) return '需同意隐私协议才能使用定位';
  return null;
}

/**
 * 调用隐私接口前先确保已获授权。
 * 真值 → 可以继续调用隐私接口
 * 假值 → 用户拒绝或环境不支持，调用方应放弃并给提示
 *
 * 注意：即便这里返回真值，隐私接口自身仍可能因用户中途拒绝而失败，
 * 所以调用方必须同时处理接口的 fail 回调。
 */
export function ensurePrivacyAuthorized(): Promise<boolean> {
  return new Promise((resolve) => {
    const getSetting: any = (wx as any).getPrivacySetting;
    // 低于 2.32.3 的基础库不集成隐私功能，也不会拦截调用
    if (typeof getSetting !== 'function') return resolve(true);
    getSetting({
      success: (res: any) => {
        if (!res || !res.needAuthorization) return resolve(true);
        const require: any = (wx as any).requirePrivacyAuthorize;
        if (typeof require !== 'function') return resolve(false);
        // 触发官方隐私弹窗；用户同意后走 success
        require({
          success: () => resolve(true),
          fail: () => resolve(false),
        });
      },
      // 查询本身失败不阻断主流程：宁可让隐私接口自己去报错，也不要卡死用户
      fail: () => resolve(true),
    });
  });
}
