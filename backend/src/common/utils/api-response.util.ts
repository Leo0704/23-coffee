/**
 * API 统一响应结构（成功响应）
 * 
 * @example
 * // ✅ 推荐方式
 * return ApiResponse.success({ products: [...], total: 10 });
 * 
 * @example
 * // 自定义消息
 * return ApiResponse.success(user, '操作成功');
 * 
 * @param data 返回数据
 * @param message 成功提示消息（默认："success"）
 */
export class ApiResponse<T = any> {
  /**
   * 成功响应
   */
  static success<T>(data: T, message: string = 'success', traceId?: string): ApiPage<T> {
    return this.createResponse(200, message, data, traceId);
  }

  /**
   * 成功响应 - 分页数据
   */
  static paginated<T>(data: T[], total: number, page: number, pageSize: number, message: string = 'success', traceId?: string) {
    return {
      code: 200,
      message,
      data: {
        list: data,
        total,
        page,
        pageSize,
      },
      traceId: traceId || '',
    };
  }

  /**
   * 空成功响应（如删除操作）
   */
  static empty(message: string = 'success', traceId?: string) {
    return this.success(null, message, traceId);
  }

  private static createResponse<T>(code: number, message: string, data: T, traceId?: string): ApiPage<T> {
    return {
      code,
      message,
      data,
      traceId: traceId || '',
    };
  }
}

/**
 * API 统一响应类型定义（分页格式）
 */
export interface ApiPage<T> {
  code: number;          // 状态码，200 表示成功
  message: string;       // 响应消息
  data: T;               // 返回数据
  traceId: string;       // 请求追踪 ID（用于全链路追踪）
}

/**
 * 创建错误响应的辅助函数
 */
export function apiError(code: number, message: string, data?: any, traceId?: string): ApiErrorPage {
  return {
    code,
    message,
    data: data ?? null,
    traceId: traceId || '',
  };
}

/**
 * API 统一响应类型定义（错误格式）
 */
export interface ApiErrorPage {
  code: number;          // 错误码（>=10000）
  message: string;       // 错误信息
  data: any;             // 附加错误数据（可选）
  traceId: string;       // 请求追踪 ID
}
