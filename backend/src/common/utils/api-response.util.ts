/**
 * 统一响应体类型：{ code, message, data, traceId }
 *
 * 这里只保留「类型」。响应的实际包装由全局 ApiResponseInterceptor 完成
 * （见 common/interceptors/api-response.interceptor.ts），Controller 直接 return 原始对象即可。
 *
 * 历史上这里还有一个 ApiResponse 类（success/paginated/empty）与 apiError() 函数，
 * 但全仓 0 调用方——留着容易被误以为在生效，已删除。要手动构造响应体时，
 * 直接写这个类型即可（错误响应由 BizError + 全局异常过滤器产出）。
 */
export interface ApiPage<T> {
  code: number;          // 状态码，200 表示成功
  message: string;       // 响应消息
  data: T;               // 返回数据
  traceId: string;       // 请求追踪 ID（用于全链路追踪）
}
