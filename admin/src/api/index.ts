import axios from 'axios';
import { useIdempotentSubmit } from '../utils/idempotency';

const api = axios.create({ baseURL: '/api/v1' });

// 会话失效（业务码 10004 / HTTP 401）：清 token 并跳登录，避免整站静默卡“加载中”
const AUTH_FAILED = 10004;
function onAuthFailed() {
  localStorage.removeItem('adminToken');
  // 已在登录页就不跳，防循环
  if (!window.location.pathname.endsWith('/login')) {
    const redirect = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.href = `/login?redirect=${redirect}`;
  }
}

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('adminToken');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (res) => {
    const body = res.data;
    if (body && body.code === 0) return body.data;
    if (body && body.code !== 0) {
      if (body.code === AUTH_FAILED || res.status === 401) onAuthFailed();
      return Promise.reject({ code: body.code, message: body.message });
    }
    return res.data;
  },
  (err) => {
    // 业务错误现在返回 4xx 状态码：从响应体里取出 code/message，保持与 2xx 分支一致
    const body = err?.response?.data;
    if (body && typeof body === 'object' && 'code' in body && 'message' in body) {
      if (body.code === AUTH_FAILED || err?.response?.status === 401) onAuthFailed();
      return Promise.reject({ code: body.code, message: body.message });
    }
    if (err?.response?.status === 401) onAuthFailed();
    return Promise.reject(err);
  },
);

export const adminApi = {
  login: (username: string, password: string) => axios.post('/api/v1/admin/auth/login', { username, password }).then((r) => r.data.data),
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

  // 订单
  listOrders: (params?: { status?: number; page?: number; pageSize?: number }) => api.get('/admin/orders', { params }),
  getOrder: (id: number) => api.get(`/admin/orders/${id}`),
  changeOrderStatus: (id: number, status: number, note?: string) => api.post(`/admin/orders/${id}/status`, { status, note }),
  createCashOrder: (data: any, idemKey?: string) => api.post('/admin/orders/cash', data, idemKey ? { headers: { 'Idempotency-Key': idemKey } } : undefined),
  // 收银台挂单后「确认收款」：把待付款挂单置为已付款（线下现金）
  confirmCashCollect: (id: number) => api.post(`/admin/orders/${id}/collect`, {}),
  // 线下人工退款登记：店主已在线下把钱退给顾客，这里只登记记账（系统不做任何线上退款）。amount 单位：分
  registerManualRefund: (data: { refType: 'order' | 'group'; refId: number; amount: number; note?: string }) => api.post('/admin/refunds', data),
  // 退款登记台账（核算用）：倒序 + 累计登记金额
  // ── 会员引擎 ──
  memberDashboard: () => api.get('/admin/membership/dashboard'),
  listMembers: (params?: { keyword?: string; levelId?: number; sort?: string; page?: number; pageSize?: number }) => api.get('/admin/membership/members', { params }),
  memberDetail: (id: number) => api.get(`/admin/membership/members/${id}`),
  adjustPoints: (id: number, data: { change: number; note: string }) => api.post(`/admin/membership/members/${id}/points`, data),
  grantCoupon: (data: { userIds: number[]; templateId: number }) => api.post('/admin/membership/coupons/grant', data),
  listMemberLevels: () => api.get('/admin/membership/levels'),
  upsertMemberLevel: (data: any) => api.post('/admin/membership/levels', data),
  listCouponTemplates: () => api.get('/admin/membership/coupon-templates'),
  upsertCouponTemplate: (data: any) => api.post('/admin/membership/coupon-templates', data),
  listRules: () => api.get('/admin/membership/rules'),
  upsertRule: (data: any) => api.post('/admin/membership/rules', data),
  toggleRule: (id: number, status: number) => api.post(`/admin/membership/rules/${id}/toggle`, { status }),
  simulateRule: (id: number) => api.post(`/admin/membership/rules/${id}/simulate`, {}),
  ruleLogs: (id: number, page = 1) => api.get(`/admin/membership/rules/${id}/logs`, { params: { page, pageSize: 20 } }),

  listManualRefunds: (params?: { page?: number; pageSize?: number }) => api.get('/admin/refunds', { params }),

  // 已上传图片列表
  listImages: (sub: 'products' = 'products') => api.get('/uploads/list', { params: { sub } }),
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
  pushNotification: (data: { userIds?: number[]; title: string; content?: string; type?: number; link?: string }) =>
    api.post('/admin/notifications', data),
};

export default api;
