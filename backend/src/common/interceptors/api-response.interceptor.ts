import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiPage } from '../utils/api-response.util';

/**
 * 统一 API 响应拦截器
 * 
 * 作用：将所有 Controller 返回的数据包裹成统一格式 {code: 200, message: 'success', data, traceId}
 * 
 * 使用方法：
 * @UseInterceptors(ApiResponseInterceptor)
 * class ProductController {
 *   @Get()
 *   list() {
 *     return { products: [...], total: 10 }; // 会自动包装
 *   }
 * }
 */
@Injectable()
export class ApiResponseInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<ApiPage<any>> {
    return next.handle().pipe(
      map((data) => this.wrapResponse(data, context)),
    );
  }

  private wrapResponse(data: any, context: ExecutionContext): ApiPage<any> {
    const request = context.switchToHttp().getRequest();
    
    // ✅ 从中间件获取 traceId
    const traceId = request.traceId || '';
    
    // 如果已经是包装好的响应（如 BizError 或手动调用），不重复包装
    if (this.isWrappedResponse(data)) {
      return data;
    }
    
    return {
      code: 200,
      message: 'success',
      data,
      traceId,
    };
  }

  /**
   * 判断是否为已包装的响应
   */
  private isWrappedResponse(data: any): boolean {
    return data && typeof data === 'object' && 
           ('code' in data && 'message' in data && 'data' in data);
  }
}
