// Express Request 模块增强：把中间件/守卫往 req 上挂的自定义字段声明出来，
// 消除各处的 `(req as any)` 逃生舱，让读写都走类型检查。
declare namespace Express {
  interface Request {
    /** Trace 中间件写入，全链路日志/响应头同源 */
    traceId?: string;
    /** JwtAuthGuard 写入（解码后载荷）；CurrentUser 装饰器从这里取 */
    user?: { id: number; openid: string; role: number; scope?: string };
    /** express 路由匹配结果（access log 里取真实路由模板用） */
    route?: { path?: string };
  }
}
