const app = getApp<IAppOption>();
import { baseUrl as configBaseUrl, imageBase as configImageBase } from '../config';

// 把对象里所有 string 值（以 / 开头、非 http 开头）前面拼上 imageBase，转成绝对 URL
// 主要解决小程序 <image src> 不能用相对路径的问题
function absolutizeUrls(value: any, imageBase: string): any {
  if (typeof value === 'string') {
    if (value.startsWith('/') && !value.startsWith('//')) {
      return imageBase + value;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((v) => absolutizeUrls(v, imageBase));
  }
  if (value && typeof value === 'object') {
    const out: any = {};
    for (const k in value) out[k] = absolutizeUrls(value[k], imageBase);
    return out;
  }
  return value;
}

export function request<T = any>(options: {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  data?: any;
  auth?: boolean;
  silent?: boolean;
}): Promise<T> {
  const { url, method = 'GET', data, auth = true, silent = false } = options;
  const baseUrl = app?.globalData?.baseUrl || configBaseUrl;
  const imageBase = app?.globalData?.imageBase || configImageBase;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = app?.globalData?.token || wx.getStorageSync('token');
  if (auth && !token) {
    return Promise.reject({ code: 10004, message: '未登录' });
  }
  if (auth && token) {
    headers['Authorization'] = 'Bearer ' + token;
  }
  return new Promise((resolve, reject) => {
    wx.request({
      url: baseUrl + url,
      method,
      data,
      header: headers,
      success(res: any) {
        const body = res.data || {};
        if (body.code === 0) {
          resolve(absolutizeUrls(body.data, imageBase) as T);
        } else if (body.code === 10004) {
          if (!silent) wx.showToast({ title: '请重新登录', icon: 'none' });
          app?.logout?.();
          reject(body);
        } else {
          if (!silent) wx.showToast({ title: body.message || '请求失败', icon: 'none' });
          reject(body);
        }
      },
      fail(err) {
        if (!silent) wx.showToast({ title: '网络开小差了', icon: 'none' });
        reject(err);
      },
    });
  });
}

export const api = {
  wxLogin: (code: string, invitationCode?: string) =>
    request({
      url: '/auth/wx-login',
      method: 'POST',
      data: { code, invitationCode: invitationCode || undefined },
      auth: false,
    }),
  // 开发调试登录（后端仅非生产放行）：无微信 Secret 时本地进登录态用
  devLogin: () => request({ url: '/auth/dev-login', method: 'POST', data: {}, auth: false }),
  logout: () => request({ url: '/auth/logout', method: 'POST' }),

  getMe: () => request({ url: '/users/me' }),
  bindPhone: (code: string) => request({ url: '/users/me/phone', method: 'POST', data: { code } }),
  getMember: () => request({ url: '/users/me/member' }),
  getPointLogs: (page = 1) => request({ url: `/users/me/points?page=${page}` }),
  setBirthday: (birthday: string) => request({ url: '/users/me/birthday', method: 'POST', data: { birthday } }),

  getMyCoupons: () => request({ url: '/users/me/coupons' }),

  getLottery: () => request({ url: '/users/me/lottery' }),
  drawLottery: () => request({ url: '/users/me/lottery/draw', method: 'POST' }),
  getLotteryStatus: () => request({ url: '/lottery/status', auth: false }),

  listAddresses: () => request({ url: '/users/me/addresses' }),
  addAddress: (data: any) => request({ url: '/users/me/addresses', method: 'POST', data }),
  updateAddress: (id: number, data: any) => request({ url: `/users/me/addresses/${id}`, method: 'PATCH', data }),
  delAddress: (id: number) => request({ url: `/users/me/addresses/${id}`, method: 'DELETE' }),

  getSubscribeTemplates: () => request({ url: '/wx/subscribe-templates', auth: false, silent: true }),
  listNotifications: (params?: { page?: number }) => request({ url: '/notifications' + (params?.page && params.page > 1 ? '?page=' + params.page : '') }),
  unreadCount: () => request({ url: '/notifications/unread-count', silent: true }),
  readNotification: (id: number) => request({ url: `/notifications/${id}/read`, method: 'POST' }),
  readAllNotifications: () => request({ url: '/notifications/read-all', method: 'POST' }),

  getShop: (id: number) => request({ url: `/shops/${id}`, auth: false }),
  getShopProducts: (id: number, category?: number) =>
    request({ url: `/shops/${id}/products` + (category ? '?category=' + category : ''), auth: false }),
  getCategories: () => request({ url: '/categories', auth: false }),
  getShopCapacityMonth: (id: number, month: string) => request({ url: `/shops/${id}/capacity?month=${month}`, auth: false }),

  getProduct: (id: number) => request({ url: `/products/${id}`, auth: false }),

  previewOrder: (data: any) => request({ url: '/orders/preview', method: 'POST', data }),
  createOrder: (data: any) => request({ url: '/orders', method: 'POST', data }),
  // 混合单（多交付日一次付）：POST /orders/group
  createOrderGroup: (data: any) => request({ url: '/orders/group', method: 'POST', data }),
  cancelOrderGroup: (groupId: number, reason?: string) => request({ url: `/orders/group/${groupId}/cancel`, method: 'POST', data: { reason: reason || '' } }),
  payOrderGroup: (groupId: number) => request({ url: `/orders/group/${groupId}/pay`, method: 'POST', data: {} }),
  payOrderGroupWithBalance: (groupId: number) => request({ url: `/orders/group/${groupId}/pay-balance`, method: 'POST', data: {} }),
  payOrder: (id: number) => request({ url: `/orders/${id}/pay`, method: 'POST' }),
  payOrderWithBalance: (id: number) => request({ url: `/orders/${id}/pay-balance`, method: 'POST' }),
  cancelOrder: (id: number, reason?: string) => request({ url: `/orders/${id}/cancel`, method: 'POST', data: { reason } }),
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
  // 会员充值
  // 充值档位公开：未登录也拉得到（后端 @Public），拉新展示用
  rechargeTiers: () => request({ url: '/recharges/tiers', auth: false }),
  // 会员玩法卡内容（公开）：后端从发放规则实时生成
  getMemberGameplay: () => request({ url: '/member/gameplay', auth: false, silent: true }),
  createRecharge: (tierId: number) => request({ url: '/recharges', method: 'POST', data: { tierId } }),
  payRecharge: (id: number) => request({ url: `/recharges/${id}/pay`, method: 'POST', data: {} }),
  myRecharges: () => request({ url: '/recharges/mine' }),
  // 积分商城
  redeemItems: () => request({ url: '/redeems/items' }),
  doRedeem: (itemId: number) => request({ url: '/redeems', method: 'POST', data: { itemId } }),
  myRedeems: () => request({ url: '/redeems/mine' }),
};
