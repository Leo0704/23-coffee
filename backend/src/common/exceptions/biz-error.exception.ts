import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCode } from '../enums/error-code.enum';

/**
 * 标准化业务异常类
 * 
 * 所有业务逻辑中的 throw 都使用此类替代原生 Error/HttpException
 * 
 * @example
 * // ❌ 不推荐：无统一错误码、难维护
 * throw new Error('库存不足');
 * throw new HttpException('商品不存在', 404);
 * 
 * @example
 * // ✅ 推荐：标准化错误码 + 中文提示
 * throw new BizError(ErrorCode.STOCK_INSUFFICIENT, '该商品今日已卖完');
 * throw new BizError(ErrorCode.PRODUCT_NOT_FOUND, '商品不存在', { productId: 123 });
 * 
 * @param code 错误码（从 ErrorCode 枚举选择）
 * @param message 面向用户的中文提示；不传则用枚举里的通用文案（如 "参数填写有误"）
 * @param data 附加信息（调试用，不展示给用户）
 * @param status HTTP 状态码（自动计算，通常不需要手动指定）
 */
export class BizError extends HttpException {
  readonly code: number;       // 统一错误码
  readonly message: string;    // 人类可读的错误消息
  readonly data?: any;         // 附加数据（可选）

  /**
   * 根据错误码自动映射 HTTP 状态码
   */
  private static getHttpStatus(code: ErrorCode): HttpStatus {
    switch (code) {
      // 客户端错误 (4xx)
      case ErrorCode.BAD_REQUEST:
      case ErrorCode.VALIDATION_ERROR:
      case ErrorCode.SPEC_NOT_SUPPORTED:
        return HttpStatus.BAD_REQUEST;

      case ErrorCode.UNAUTHORIZED:
      case ErrorCode.JWT_INVALID:
      case ErrorCode.JWT_EXPIRED:
      case ErrorCode.JWT_MALFORMED:
        return HttpStatus.UNAUTHORIZED;

      case ErrorCode.FORBIDDEN:
      case ErrorCode.PERMISSION_DENIED:
      case ErrorCode.ADMIN_REQUIRED:
      case ErrorCode.ACCOUNT_LOCKED:
        return HttpStatus.FORBIDDEN;

      case ErrorCode.NOT_FOUND:
      case ErrorCode.DATABASE_NOT_FOUND:
      case ErrorCode.ORDER_NOT_FOUND:
      case ErrorCode.PRODUCT_NOT_FOUND:
      case ErrorCode.COUPON_NOT_FOUND:
      case ErrorCode.MEMBER_NOT_FOUND:
      case ErrorCode.CATEGORY_NOT_FOUND:
      case ErrorCode.MATERIAL_NOT_FOUND:
        return HttpStatus.NOT_FOUND;

      case ErrorCode.CONFLICT:
      case ErrorCode.DUPLICATE_DATA:
        return HttpStatus.CONFLICT;

      case ErrorCode.TOO_MANY_REQUESTS:
        return HttpStatus.TOO_MANY_REQUESTS;

      // 服务端错误 (5xx)
      case ErrorCode.INTERNAL_SERVER_ERROR:
      case ErrorCode.DATABASE_QUERY:
      case ErrorCode.REDIS_CONNECTION:
      case ErrorCode.REDIS_OPERATION:
      case ErrorCode.WX_PAY_CALLBACK_INVALID:
      case ErrorCode.POINTS_TRANSACTION_FAILED:
        return HttpStatus.INTERNAL_SERVER_ERROR;

      default:
        // 默认返回 400（客户端错误）
        return HttpStatus.BAD_REQUEST;
    }
  }

  constructor(code: ErrorCode, message?: string, data?: any, status?: HttpStatus) {
    const httpStatus = status || BizError.getHttpStatus(code);
    // 中文提示优先用调用方传的；没传才退回枚举里的通用文案（如 "参数填写有误"）
    const msg = message || BizError.getErrorMessage(code);

    // ⚠️ 注意：必须在访问 this 前调用 super()
    super({
      code,
      message: msg,
      data: data ?? null,
    }, httpStatus);

    this.code = code;
    this.message = msg;
    this.data = data;
  }

  private static getErrorMessage(code: ErrorCode): string {
    // 如果枚举中有默认消息则用之；否则返回"未知错误"
    return Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, code)
      ? ERROR_MESSAGES[code]
      : '未知错误，请联系管理员';
  }
}

// 引入错误码消息映射
import { ERROR_MESSAGES } from '../enums/error-code.enum';
