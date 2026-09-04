import axios from 'axios';

const api = axios.create({ baseURL: '/api/v1' });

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
      return Promise.reject({ code: body.code, message: body.message });
    }
    return res.data;
  },
  (err) => {
    // 业务错误现在返回 4xx 状态码：从响应体里取出 code/message，保持与 2xx 分支一致
    const body = err?.response?.data;
    if (body && typeof body === 'object' && 'code' in body && 'message' in body) {
      return Promise.reject({ code: body.code, message: body.message });
    }
    return Promise.reject(err);
  },
);

export const adminApi = {
  login: (username: string, password: string) => axios.post('/api/v1/admin/auth/login', { username, password }).then((r) => r.data.data),
  dashboard: () => api.get('/admin/dashboard'),
  statsOverview: () => api.get('/admin/stats/overview'),

  // 店铺
  getShop: () => api.get('/admin/shop'),
  updateShop: (data: any) => api.patch('/admin/shop', data),

  // 分类管理
  listCategories: () => api.get('/categories/admin'),
  createCategory: (data: { name: string; parentId?: number; sortOrder?: number }) => api.post('/categories', data),
  updateCategory: (id: number, data: { name?: string; sortOrder?: number; isActive?: number }) => api.patch(`/categories/${id}`, data),
  deleteCategory: (id: number) => api.delete(`/categories/${id}`),

  // 库存管理
  stockOverview: () => api.get('/stock/overview'),
  stockLogs: (params?: { productId?: number; page?: number; pageSize?: number }) => api.get('/stock/logs', { params }),
  setStock: (id: number, stock: number, note?: string) => api.post(`/stock/products/${id}`, { stock, note }),

  // 产品
  listProducts: () => api.get('/admin/products'),
  getProduct: (id: number) => api.get(`/admin/products/${id}`),
  createProduct: (data: any) => api.post('/admin/products', data),
  updateProduct: (id: number, data: any) => api.patch(`/admin/products/${id}`, data),
  toggleProduct: (id: number) => api.post(`/admin/products/${id}/toggle`),

  // 原料与商品用料
  listIngredients: (shopId: number) => api.get(`/shops/${shopId}/ingredients`),
  createIngredient: (shopId: number, data: any) => api.post(`/shops/${shopId}/ingredients`, data),
  setProductIngredients: (id: number, items: { ingredientId: number; qty?: number; unit?: string }[]) =>
    api.put(`/admin/products/${id}/ingredients`, { items }),

  // 订单
  listOrders: (params?: { status?: number; page?: number; pageSize?: number }) => api.get('/admin/orders', { params }),
  getOrder: (id: number) => api.get(`/admin/orders/${id}`),
  changeOrderStatus: (id: number, status: number, note?: string) => api.post(`/admin/orders/${id}/status`, { status, note }),
  addOrderProgress: (id: number, data: any) => api.post(`/admin/orders/${id}/progress`, data),
  agreeRefund: (id: number, note?: string) => api.post(`/orders/${id}/refund/agree`, { note }),
  rejectRefund: (id: number, note?: string) => api.post(`/orders/${id}/refund/reject`, { note }),

  // 已上传图片列表
  listImages: (sub: 'products' = 'products') => api.get('/uploads/list', { params: { sub } }),
  // 上传图片（base64）
  uploadImage: (sub: 'products', dataUrl: string, filename?: string) =>
    api.post('/uploads/local', { sub, dataUrl, filename }),
  // 删除图片
  removeImage: (sub: 'products', url: string) =>
    api.delete('/uploads/local', { data: { sub, url } }),

  // 产能规则（按店铺维度管理：每日最多能做多少）
  listCapacityRules: (shopId: number) => api.get(`/shops/${shopId}/capacity-rules`),
  addCapacityRule: (shopId: number, data: { type: number; weekday?: number; specificDate?: string; maxCapacity: number; enabled?: number; note?: string }) =>
    api.post(`/shops/${shopId}/capacity-rules`, data),
  updateCapacityRule: (shopId: number, rid: number, data: any) =>
    api.patch(`/shops/${shopId}/capacity-rules/${rid}`, data),
  deleteCapacityRule: (shopId: number, rid: number) =>
    api.delete(`/shops/${shopId}/capacity-rules/${rid}`),
  // 关单日
  closeDay: (shopId: number, date: string, reason: string) =>
    api.post(`/shops/${shopId}/close-day`, { date, reason }),

  // 优惠券
  listCoupons: () => api.get('/admin/coupons'),
  createCoupon: (data: any) => api.post('/admin/coupons', data),
  updateCoupon: (id: number, data: any) => api.patch(`/admin/coupons/${id}`, data),
  toggleCoupon: (id: number) => api.post(`/admin/coupons/${id}/toggle`),
  issueCoupon: (id: number, userIds: number[]) => api.post(`/admin/coupons/${id}/issue`, { userIds }),

  // 抽奖
  getLotteryConfig: () => api.get('/admin/lottery/config'),
  updateLotteryConfig: (data: any) => api.patch('/admin/lottery/config', data),
  listLotteryPrizes: () => api.get('/admin/lottery/prizes'),
  createLotteryPrize: (data: any) => api.post('/admin/lottery/prizes', data),
  updateLotteryPrize: (id: number, data: any) => api.patch(`/admin/lottery/prizes/${id}`, data),
  toggleLotteryPrize: (id: number) => api.post(`/admin/lottery/prizes/${id}/toggle`),
  deleteLotteryPrize: (id: number) => api.delete(`/admin/lottery/prizes/${id}`),


  // 用户与通知
  listUsers: (params?: { keyword?: string; page?: number; pageSize?: number }) => api.get('/admin/users', { params }),
  getUser: (id: number) => api.get(`/admin/users/${id}`),
  getUserPoints: (id: number, params?: { page?: number; pageSize?: number }) => api.get(`/admin/users/${id}/points`, { params }),
  getUserCoupons: (id: number) => api.get(`/admin/users/${id}/coupons`),
  getUserOrders: (id: number, params?: { page?: number; pageSize?: number }) => api.get(`/admin/users/${id}/orders`, { params }),
  pushNotification: (data: { userIds?: number[]; title: string; content?: string; type?: number; link?: string }) =>
    api.post('/admin/notifications', data),
};

export default api;
