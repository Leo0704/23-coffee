import axios from 'axios';
import { notifyGlobalToast } from '../components/Toast';

const api = axios.create({ baseURL: '/api/v1' });

// —— 与后端契约对齐（唯一定义处见 backend/src/common/enums/error-code.enum.ts）——
// 成功码沿用 HTTP 语义：200 = 成功。旧的 0 已废弃，不要再用它判成败。
const OK = 200;
// 认证类错误码：20001 凭证无效 / 20002 已过期 / 20003 格式错误 → 视为会话失效，回登录页。
// ⚠️ 10004 已不是认证码（现为「资源不存在」），继续判它会把「资源不存在」误当掉线。
const AUTH_ERROR_CODES = [20001, 20002, 20003];
export const isAuthError = (code: unknown): boolean => AUTH_ERROR_CODES.indexOf(Number(code)) >= 0;

// 会话失效：清 token 并跳登录，避免整站静默卡“加载中”
function onAuthFailed() {
  localStorage.removeItem('adminToken');
  // 已在登录页就不跳，防循环
  if (!window.location.pathname.endsWith('/login')) {
    const redirect = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.href = `/login?redirect=${redirect}`;
  }
}

// 把后端统一报文 {code,message,data} 归一成 {code,message}；非统一报文原样透传
function toBizError(body: unknown, fallback: unknown) {
  if (body && typeof body === 'object' && 'code' in body && 'message' in body) {
    return { code: (body as any).code, message: (body as any).message };
  }
  return fallback;
}

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('adminToken');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (res) => {
    const body = res.data;
    // 未按统一格式包装的响应（极少数）原样返回
    if (!body || typeof body !== 'object' || !('code' in body)) return res.data;
    if (body.code === OK) return body.data;
    if (isAuthError(body.code)) onAuthFailed();
    return Promise.reject({ code: body.code, message: body.message });
  },
  (err) => {
    // 业务错误返回 4xx 状态码：从响应体里取出 code/message，保持与 2xx 分支一致
    const rejected: any = toBizError(err?.response?.data, err);
    if (rejected?.code !== undefined && isAuthError(rejected.code)) onAuthFailed();
    else if (err?.response?.status === 401) onAuthFailed();
    else {
      // 断网 / 5xx / 限流（429）：各页大多是 .catch(() => {})，失败后页面会渲染成
      // 「没有订单 / 今天没有可售商品」—— 店主会真的以为没单而漏做。这里统一给一个看得见的提示。
      // 判定按「请求方法」区分，避免同一次失败弹两遍：
      //   GET（页面加载）—— 页面里根本没人处理失败，一律提示（含 4xx/429）；
      //   非 GET（用户操作）—— 只在根本不是业务错误时提示（断网 / 5xx）：
      //     业务错误（4xx 带 code）与限流会有各页自己 flash，再弹一次就重复了。
      const method = String(err?.config?.method || 'get').toLowerCase();
      const status = Number(err?.response?.status || 0);
      const isLoad = method === 'get';
      const infra = !err?.response || status >= 500;
      if (isLoad || infra) {
        notifyGlobalToast(`${isLoad ? '加载失败' : '请求失败'}：${rejected?.message || '网络或服务异常，请稍后重试'}`);
      }
    }
    return Promise.reject(rejected);
  },
);

export const adminApi = {
  // 登录单独走裸 axios（不套上面的拦截器）：失败时要把后端的中文提示原样透出，
  // 且不能被「会话失效」逻辑当成掉线弹跳。密码错误后端返回 20001，锁定返回 400 类。
  login: (username: string, password: string) =>
    axios.post('/api/v1/admin/auth/login', { username, password }).then(
      (r) => r.data?.data,
      (err) => Promise.reject(toBizError(err?.response?.data, err)),
    ),
  dashboard: () => api.get('/admin/dashboard'),
  ledger: (range: string) => api.get('/admin/ledger', { params: { range } }),
  alerts: () => api.get('/admin/alerts'),
  statsProducts: (range: 'today' | '7d' | 'month' = '7d') => api.get('/admin/stats/products', { params: { range } }),

  // 店铺
  getShop: () => api.get('/admin/shop'),
  updateShop: (data: any) => api.patch('/admin/shop', data),

  // 分类管理
  listCategories: () => api.get('/categories/admin'),
  createCategory: (data: { name: string; parentId?: number; sortOrder?: number; weekday?: number; sugarIce?: number; contactOnly?: number; preorder?: number; madeNow?: number }) => api.post('/categories', data),
  updateCategory: (id: number, data: { name?: string; sortOrder?: number; isActive?: number; weekday?: number | null; sugarIce?: number; contactOnly?: number; preorder?: number; madeNow?: number }) => api.patch(`/categories/${id}`, data),
  deleteCategory: (id: number) => api.delete(`/categories/${id}`),

  // 库存管理
  stockOverview: () => api.get('/stock/overview'),
  stockLogs: (params?: { productId?: number; page?: number; pageSize?: number }) => api.get('/stock/logs', { params }),
  setStock: (id: number, stock: number, note?: string) => api.post(`/stock/products/${id}`, { stock, note }),
  setQuota: (id: number, dailyQuota: number) => api.post(`/stock/products/${id}/quota`, { dailyQuota }),

  // 产品
  listProducts: () => api.get('/admin/products'),
  getProduct: (id: number) => api.get(`/admin/products/${id}`),
  createProduct: (data: any) => api.post('/admin/products', data),
  updateProduct: (id: number, data: any) => api.patch(`/admin/products/${id}`, data),
  toggleProduct: (id: number) => api.post(`/admin/products/${id}/toggle`),
  deleteProduct: (id: number) => api.delete(`/admin/products/${id}`),

  // 订单
  listOrders: (params?: { status?: number; page?: number; pageSize?: number }) => api.get('/admin/orders', { params }),
  getOrder: (id: number) => api.get(`/admin/orders/${id}`),
  changeOrderStatus: (id: number, status: number, note?: string) => api.post(`/admin/orders/${id}/status`, { status, note }),
  createCashOrder: (data: any, idemKey?: string) => api.post('/admin/orders/cash', data, idemKey ? { headers: { 'Idempotency-Key': idemKey } } : undefined),
  // 收银台挂单后「确认收款」：把待付款挂单置为已付款（线下现金）
  confirmCashCollect: (id: number) => api.post(`/admin/orders/${id}/collect`, {}),
  // 撤销余额支付单：余额秒退回用户（不碰现金台账）
  voidBalanceOrder: (id: number) => api.post(`/admin/orders/${id}/balance-void`, {}),
  // 线下人工退款登记：店主已在线下把钱退给顾客，这里只登记记账（系统不做任何线上退款）。amount 单位：分
  registerManualRefund: (data: { refType: 'order' | 'group'; refId: number; amount: number; note?: string }) => api.post('/admin/refunds', data),
  // 退款登记台账（核算用）：倒序 + 累计登记金额
  listManualRefunds: (params?: { page?: number; pageSize?: number }) => api.get('/admin/refunds', { params }),

  // 已上传图片列表
  listImages: (sub: 'products' = 'products') => api.get('/uploads/list', { params: { sub } }),

  // 堂食桌码：扫桌码下单用（店铺设置里先填桌数）
  listDineCodes: () => api.get('/admin/dine-codes'),
  // tableNo 不传 = 批量补齐缺失的；force=1 才连已生成的也重做（换过小程序页面时用）
  generateDineCodes: (data: { tableNo?: number; force?: number }) => api.post('/admin/dine-codes/generate', data),
  // 上传图片（base64）
  uploadImage: (sub: 'products', dataUrl: string, filename?: string) =>
    api.post('/uploads/local', { sub, dataUrl, filename }),
  // 删除图片
  removeImage: (sub: 'products', url: string) =>
    api.delete('/uploads/local', { data: { sub, url } }),

  // 紧急关单（产能规则已移除）
  closeDay: (shopId: number, date: string, reason: string) =>
    api.post(`/shops/${shopId}/close-day`, { date, reason }),

  // 耗材管理
  listMaterials: () => api.get('/admin/materials'),
  createMaterial: (data: { name: string; unit: string; stock?: number; alertThreshold?: number }) => api.post('/admin/materials', data),
  updateMaterial: (id: number, data: { name?: string; unit?: string; alertThreshold?: number; isActive?: number }) => api.patch(`/admin/materials/${id}`, data),
  restockMaterial: (id: number, data: { amount?: number; target?: number; note?: string }) => api.post(`/admin/materials/${id}/restock`, data),
  deleteMaterial: (id: number) => api.delete(`/admin/materials/${id}`),
  listMaterialLogs: (params?: { materialId?: number; page?: number; pageSize?: number }) => api.get('/admin/materials/logs', { params }),
  getProductRecipe: (id: number) => api.get(`/admin/materials/products/${id}/recipe`),
  saveProductRecipe: (id: number, items: { materialId: number; qtyPerUnit: number; scene?: number }[]) => api.put(`/admin/materials/products/${id}/recipe`, { items }),

  // 用户与通知
  listUsers: (params?: { keyword?: string; page?: number; pageSize?: number }) => api.get('/admin/users', { params }),
  // 手动新增会员（到店顾客办会员，无需微信）
  createUser: (data: { nickname: string; phone?: string; note?: string }) => api.post('/admin/users', data),
  getUser: (id: number) => api.get(`/admin/users/${id}`),
  getUserOrders: (id: number, params?: { page?: number; pageSize?: number }) => api.get(`/admin/users/${id}/orders`, { params }),
  getUserPoints: (id: number, params?: { page?: number; pageSize?: number }) => api.get(`/admin/users/${id}/points`, { params }),
  getUserCoupons: (id: number) => api.get(`/admin/users/${id}/coupons`),
  getUserBalanceLogs: (id: number, params?: { page?: number; pageSize?: number }) => api.get(`/admin/users/${id}/balance-logs`, { params }),
  rechargeBalance: (id: number, amount: number, note?: string, idemKey?: string) =>
    api.post(`/admin/users/${id}/balance/recharge`, { amount, note }, idemKey ? { headers: { 'Idempotency-Key': idemKey } } : undefined),
  adjustBalance: (id: number, amount: number, note: string, idemKey?: string) =>
    api.post(`/admin/users/${id}/balance/adjust`, { amount, note }, idemKey ? { headers: { 'Idempotency-Key': idemKey } } : undefined),
  pushNotification: (data: { userIds?: number[]; title: string; content?: string; type?: number; link?: string }) =>
    api.post('/admin/notifications', data),

  listCoupons: () => api.get('/admin/coupons'),
  createCoupon: (data: any) => api.post('/admin/coupons', data),
  updateCoupon: (id: number, data: any) => api.patch(`/admin/coupons/${id}`, data),
  toggleCoupon: (id: number) => api.post(`/admin/coupons/${id}/toggle`),
  toggleShowInMember: (id: number) => api.post(`/admin/coupons/${id}/show-member`, {}),
  deleteCoupon: (id: number) => api.delete(`/admin/coupons/${id}`),
  issueCoupon: (id: number, userIds: number[]) => api.post(`/admin/coupons/${id}/issue`, { userIds }),
  listGrantRules: () => api.get('/admin/grant-rules'),
  updateGrantRule: (scene: string, data: any) => api.patch(`/admin/grant-rules/${scene}`, data),
  getLotteryConfig: () => api.get('/admin/lottery/config'),
  updateLotteryConfig: (data: any) => api.patch('/admin/lottery/config', data),
  listLotteryPrizes: () => api.get('/admin/lottery/prizes'),
  createLotteryPrize: (data: any) => api.post('/admin/lottery/prizes', data),
  updateLotteryPrize: (id: number, data: any) => api.patch(`/admin/lottery/prizes/${id}`, data),
  toggleLotteryPrize: (id: number) => api.post(`/admin/lottery/prizes/${id}/toggle`),
  deleteLotteryPrize: (id: number) => api.delete(`/admin/lottery/prizes/${id}`),
  listRechargeTiers: () => api.get('/admin/recharge-tiers'),
  saveRechargeTier: (data: any) => data.id ? api.patch(`/admin/recharge-tiers/${data.id}`, data) : api.post('/admin/recharge-tiers', data),
  toggleRechargeTier: (id: number) => api.post(`/admin/recharge-tiers/${id}/toggle`),
  deleteRechargeTier: (id: number) => api.delete(`/admin/recharge-tiers/${id}`),
  listRedeemItems: () => api.get('/admin/redeem-items'),
  saveRedeemItem: (data: any) => data.id ? api.patch(`/admin/redeem-items/${data.id}`, data) : api.post('/admin/redeem-items', data),
  toggleRedeemItem: (id: number) => api.post(`/admin/redeem-items/${id}/toggle`),
  deleteRedeemItem: (id: number) => api.delete(`/admin/redeem-items/${id}`),
  listRedeemOrders: (params?: { status?: number; page?: number; pageSize?: number }) => api.get('/admin/redeem-orders', { params }),
  voidRedeemOrder: (id: number) => api.post(`/admin/redeem-orders/${id}/void`),
};

export default api;
