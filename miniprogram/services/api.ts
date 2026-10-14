const app = getApp<IAppOption>();
import { baseUrl as configBaseUrl, imageBase as configImageBase } from '../config';

// 把对象里所有 string 值（以 / 开头、非 http 开头）前面拼上 imageBase，转成绝对 URL
// 主要解决小程序 <image src> 不能用相对路径的问题。
//
// 为什么要“惰性克隆”（改之前是无条件重建整棵对象树）：
// 订单列表/商品列表这类大数组每个响应都要全量重建 + 制造同样大小的垃圾，
// 而实际需要改的往往只是其中几个图片字段。现在只有真的改过才复制，
// 没改过的分支连引用都不变（结构共享），大列表的空转成本降为一次遍历。
function absolutizeUrls(value: any, imageBase: string): any {
  if (typeof value === 'string') {
    if (value.startsWith('/') && !value.startsWith('//')) {
      return imageBase + value;
    }
    return value;
  }
  if (Array.isArray(value)) {
    let out: any[] | null = null;
    for (let i = 0; i < value.length; i++) {
      const next = absolutizeUrls(value[i], imageBase);
      if (next !== value[i]) {
        if (!out) out = value.slice();
        out[i] = next;
      }
    }
    return out || value;
  }
  if (value && typeof value === 'object') {
    let out: any = null;
    for (const k in value) {
      const cur = value[k];
      const next = absolutizeUrls(cur, imageBase);
      if (next !== cur) {
        if (!out) out = { ...value };
        out[k] = next;
      }
    }
    return out || value;
  }
  return value;
}

// 登录态失效防抖：多个并发请求同时收到认证类错误时只弹一次 toast、跳一次「我的」（跳转完成才释放）
let reloginPending = false;

// 后端统一错误码（见 backend/src/common/enums/error-code.enum.ts）：
//   10002 未授权 / 20001 令牌无效 / 20002 令牌过期 / 20003 令牌格式错误
// 这几个都归为「未登录/登录失效」，页面用它决定显示「去登录」而不是「加载失败」
const AUTH_ERROR_CODES = [10002, 20001, 20002, 20003];
const OK = 200; // 成功码：HTTP 语义，200 = 成功
// 默认超时：微信默认 60s 太长，用户界面会长时间没反馈，看起来就像卡死。
// 写操作会改状态，重试有重复提交风险，所以给宽一点；支付类调用方自行传 30s。
const DEFAULT_TIMEOUT_MS = 15000;
const PAY_TIMEOUT_MS = 30000;
export const isAuthError = (code: any): boolean => AUTH_ERROR_CODES.indexOf(Number(code)) >= 0;

export function request<T = any>(options: {
  url: string;
  // ⚠️ 方法白名单里**没有 PATCH**：wx.request 官方只支持 OPTIONS/GET/HEAD/POST/PUT/DELETE/TRACE/CONNECT，
  //    传 PATCH 在真机会直接失败（后端却是 @Patch 路由，前后端一直是对不上的）。
  //    改地址走 PUT，后端同时保留了 PATCH 以兼容旧版本小程序。
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  data?: any;
  auth?: boolean;
  silent?: boolean;
  /** 幂等键：带此 key 的请求由后端幂等中间件兑底（同 key 5 分钟内返回首次结果，防双击/重试重复扣） */
  idemKey?: string;
  /** 超时毫秒；默认 15s，支付/下单类传 30s */
  timeout?: number;
  /** 网络层失败时最多尝试几次（含首次）。默认 GET 试 2 次，写操作只试 1 次 */
  attempts?: number;
}): Promise<T> {
  const { url, method = 'GET', data, auth = true, silent = false, idemKey } = options;
  const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
  // 只重试**网络层**失败（超时/断网/DNS），且只重试幂等的读请求：
  // 写操作重试可能重复提交（下单/支付另有幂等键兜底，但没必要多试）
  const maxAttempts = options.attempts ?? (method === 'GET' ? 2 : 1);
  const baseUrl = app?.globalData?.baseUrl || configBaseUrl;
  const imageBase = app?.globalData?.imageBase || configImageBase;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = app?.globalData?.token || wx.getStorageSync('token');
  if (auth && !token) {
    return Promise.reject({ code: 10002, message: '未登录' });
  }
  if (auth && token) {
    headers['Authorization'] = 'Bearer ' + token;
  }
  if (idemKey) {
    headers['Idempotency-Key'] = idemKey;
  }
  return new Promise((resolve, reject) => {
    const send = (attemptNo: number) => {
      wx.request({
        url: baseUrl + url,
        method,
        data,
        header: headers,
        timeout,
        success(res: any) {
          const body = res.data || {};
          if (body.code === OK) {
            resolve(absolutizeUrls(body.data, imageBase) as T);
          } else if (isAuthError(body.code)) {
            // 登录态失效统一处理：全局只弹一次、只跳一次（防并发多请求同时 401 弹 N 个 toast/跳 N 次）。
            // 各页面无需再自己拦截；业务页面用 isAuthError(err.code) 隐藏错误 UI、显示「去登录」即可。
            if (!reloginPending) {
              reloginPending = true;
              if (!silent) wx.showToast({ title: '请重新登录', icon: 'none' });
              app?.logout?.();
              // 登录入口在「我的」tab，跳过去引导重新登录，防受保护页静默卡死
              setTimeout(() => {
                wx.switchTab({ url: '/pages/profile/profile', complete: () => { reloginPending = false; } });
              }, 600);
            }
            reject(body);
          } else {
            // 已经拿到服务端响应（业务失败）——重试没有意义，直接抛给页面
            if (!silent) wx.showToast({ title: body.message || '请求失败', icon: 'none' });
            reject(body);
          }
        },
        fail(err) {
          // 网络层失败（超时/断网）才重试：用户不该为一次网络抖动重新点一遍
          if (attemptNo < maxAttempts) {
            send(attemptNo + 1);
            return;
          }
          if (!silent) wx.showToast({ title: '网络开小差了', icon: 'none' });
          reject(err);
        },
      });
    };
    send(1);
  });
}

export const api = {
  wxLogin: (code: string, invitationCode?: string) =>
    request({
      url: '/auth/wx-login',
      method: 'POST',
      data: { code, invitationCode },
      auth: false,
    }),
  // 开发调试登录（后端仅非生产放行）：无微信 Secret 时本地进登录态用
  devLogin: () => request({ url: '/auth/dev-login', method: 'POST', data: {}, auth: false }),
  logout: () => request({ url: '/auth/logout', method: 'POST' }),

  getMe: () => request({ url: '/users/me' }),
  getMember: () => request({ url: '/users/me/member' }),
  getPointLogs: (page = 1) => request({ url: `/users/me/points?page=${page}` }),
  setBirthday: (birthday: string) => request({ url: '/users/me/birthday', method: 'POST', data: { birthday } }),
  getMyCoupons: () => request({ url: '/users/me/coupons' }),
  getLottery: () => request({ url: '/users/me/lottery' }),
  drawLottery: () => request({ url: '/users/me/lottery/draw', method: 'POST' }),
  getLotteryStatus: () => request({ url: '/lottery/status', auth: false }),
  getMemberGameplay: () => request({ url: '/member/gameplay', auth: false, silent: true }),
  rechargeTiers: () => request({ url: '/recharges/tiers', auth: false }),
  createRecharge: (tierId: number) => request({ url: '/recharges', method: 'POST', data: { tierId } }),
  // 支付/下单类走 30s 超时：它们要等微信侧预下单，15s 偶发不够，超时重试反而制造重复单风险
  payRecharge: (id: number) => request({ url: `/recharges/${id}/pay`, method: 'POST', data: {}, timeout: PAY_TIMEOUT_MS }),
  myRecharges: () => request({ url: '/recharges/mine' }),
  redeemItems: () => request({ url: '/redeems/items' }),
  doRedeem: (itemId: number) => request({ url: '/redeems', method: 'POST', data: { itemId } }),
  myRedeems: () => request({ url: '/redeems/mine' }),
  bindPhone: (code: string) => request({ url: '/users/me/phone', method: 'POST', data: { code } }),
  listAddresses: () => request({ url: '/users/me/addresses' }),
  addAddress: (data: any, idemKey?: string) => request({ url: '/users/me/addresses', method: 'POST', data, idemKey }),
  updateAddress: (id: number, data: any) => request({ url: `/users/me/addresses/${id}`, method: 'PUT', data }),
  delAddress: (id: number) => request({ url: `/users/me/addresses/${id}`, method: 'DELETE' }),

  getSubscribeTemplates: () => request({ url: '/wx/subscribe-templates', auth: false, silent: true }),
  listNotifications: (params?: { page?: number }) => request({ url: '/notifications' + (params?.page && params.page > 1 ? '?page=' + params.page : '') }),
  readNotification: (id: number) => request({ url: `/notifications/${id}/read`, method: 'POST' }),
  readAllNotifications: () => request({ url: '/notifications/read-all', method: 'POST' }),
  // 未读数：给 tabBar 红点用，silent = 失败不弹 toast（红点拉不到不该打扰用户）
  unreadCount: () => request({ url: '/notifications/unread-count', silent: true }),

  getShop: (id: number) => request({ url: `/shops/${id}`, auth: false }),
  getShopProducts: (id: number, category?: number) =>
    request({ url: `/shops/${id}/products` + (category ? '?category=' + category : ''), auth: false }),
  getCategories: () => request({ url: '/categories', auth: false }),
  getShopCapacityMonth: (id: number, month: string) => request({ url: `/shops/${id}/capacity?month=${month}`, auth: false }),
  // 扫桌码后校验桌号是否存在（auth:false：进店先确认桌号，此时可能还没登录）
  checkDineTable: (id: number, tableNo: number) =>
    request({ url: `/shops/${id}/dine?table=${tableNo}`, auth: false, silent: true }),

  getProduct: (id: number) => request({ url: `/products/${id}`, auth: false }),

  previewOrder: (data: any) => request({ url: '/orders/preview', method: 'POST', data }),
  previewOrderGroup: (data: any) => request({ url: '/orders/group/preview', method: 'POST', data }),
  // 混合单（多交付日一次付）：POST /orders/group
  createOrder: (data: any, idemKey?: string) => request({ url: '/orders', method: 'POST', data, idemKey, timeout: PAY_TIMEOUT_MS }),
  createOrderGroup: (data: any, idemKey?: string) => request({ url: '/orders/group', method: 'POST', data, idemKey, timeout: PAY_TIMEOUT_MS }),
  cancelOrderGroup: (groupId: number, reason?: string) => request({ url: `/orders/group/${groupId}/cancel`, method: 'POST', data: { reason: reason || '' } }),
  payOrderGroup: (groupId: number) => request({ url: `/orders/group/${groupId}/pay`, method: 'POST', data: {}, timeout: PAY_TIMEOUT_MS }),
  payOrderGroupWithBalance: (groupId: number) => request({ url: `/orders/group/${groupId}/pay-balance`, method: 'POST', data: {}, timeout: PAY_TIMEOUT_MS }),
  payOrder: (id: number, idemKey?: string) => request({ url: `/orders/${id}/pay`, method: 'POST', idemKey, timeout: PAY_TIMEOUT_MS }),
  payOrderWithBalance: (id: number) => request({ url: `/orders/${id}/pay-balance`, method: 'POST', timeout: PAY_TIMEOUT_MS }),
  cancelOrder: (id: number, reason?: string, idemKey?: string) => request({ url: `/orders/${id}/cancel`, method: 'POST', data: { reason }, idemKey }),
  getOrder: (id: number) => request({ url: `/orders/${id}` }),
  // 组合单详情（混合单一次付多子单）
  getOrderGroup: (groupId: number) => request({ url: `/orders/group/${groupId}` }),
  listOrders: (params?: { status?: string; page?: number; pageSize?: number; excludeGroups?: number[] }) => {
    const q: string[] = [];
    if (params?.status) q.push('status=' + encodeURIComponent(params.status));
    if (params?.page) q.push('page=' + params.page);
    if (params?.pageSize) q.push('pageSize=' + params.pageSize);
    if (params?.excludeGroups && params.excludeGroups.length) q.push('excludeGroups=' + params.excludeGroups.join(','));
    return request({ url: '/orders' + (q.length ? '?' + q.join('&') : '') });
  },
};
