# 统一错误码体系 - 代码清单

> ⚠️ **先看这里：这次迁移改了对外报文格式，是破坏性变更。**
> 成功码 `0` → `200`，未登录 `10004` → `20001`。**小程序/后台必须与后端同批上线**，
> 否则客户端会把所有成功响应判为失败（详见 `src/common/GUIDE_MIGRATION_TO_ERROR_CODE.md` 开头，
> 契约由 `backend/test/api-contract.e2e-spec.ts` 守着）。
>
> 本文中的行数/调用处数字为写作时快照，会随代码变动。

## ✅ 已完成的核心组件

### 📁 1. 错误码枚举定义

**文件:** `backend/src/common/enums/error-code.enum.ts`

**包含内容：**
- **74 个预定义错误码（无重复值）**，分类如下：
  - 系统级异常 (1xxxx): HTTP/数据库/Redis/文件
  - 认证授权类 (2xxxx): JWT/权限/账号安全
  - 业务校验失败 (3xxxx): 订单/商品/会员/积分/耗材/店铺
  - 第三方服务 (4xxxx): 微信支付/短信通知
- **错误码到消息的默认映射** (`ERROR_MESSAGES`)
- **错误码分类枚举** (`ErrorCodeCategory`)

**使用示例：**
```typescript
import { ErrorCode } from '../common';

// 查看所有可用错误码
console.log(ErrorCode.STOCK_INSUFFICIENT); // 输出：32003
```

---

### 📁 2. BizError 标准化异常类

**文件:** `backend/src/common/exceptions/biz-error.exception.ts`

**核心功能：**
- ✅ **自动 HTTP 状态码映射**（根据错误码自动计算 400/401/404/500 等）
- ✅ **中文提示优先**：不传则用枚举默认文案
- ✅ **支持附加数据**（第 3 参，仅排查用）

**签名：`BizError(code, message?, data?`)——第 2 参是提示语，第 3 参才是数据**

**使用示例：**
```typescript
import { BizError, ErrorCode } from '../common';

// ❌ 不推荐
throw new Error('库存不足');
throw new HttpException('商品不存在', 404);

// ✅ 推荐
throw new BizError(ErrorCode.STOCK_INSUFFICIENT, '该商品今日已卖完');
throw new BizError(ErrorCode.PRODUCT_NOT_FOUND, '商品不存在', { productId: 123 });
```

> ⚠️ 本类的签名曾从 `(code, data?, status?)` 改为 `(code, message?, data?, status?)`。
> 改动前，把中文提示写在第 2 位的调用会被当成 data，**顾客看到的是枚举通用文案**
> （如“参数填写有误”），共影响 53 处，已全量修复。

---

### 📁 3. 全局异常过滤器增强

**文件:** `backend/src/common/filters/all-exceptions.filter.ts`

**改进内容：**
- ✅ 完善对 `BizError` 的支持
- ✅ 添加响应头 `X-Response-Code`
- ✅ 统一日志格式 `[traceId] METHOD URL -> code message`

> `x-trace-id` 响应头由 `TraceMiddleware` 统一设置（成功/失败响应都有），本过滤器不重复设。
> （曾另设一个 `X-Trance-ID`——拼写笔误且与中间件重复，已删除。）

**响应头示例：**
```http
HTTP/1.1 400 Bad Request
X-Response-Code: 32003
X-Trace-ID: n1m2k3l4j5h6g7f8
Content-Type: application/json

{
  "code": 32003,
  "message": "库存不足",
  "data": null,
  "traceId": "n1m2k3l4j5h6g7f8"
}
```

---

### 📁 4. 响应工具类（已瘦身为纯类型）

**文件:** `backend/src/common/utils/api-response.util.ts`

现仅保留 `ApiPage<T>` 类型（`{ code, message, data, traceId }`）。

> ✅ **已删除**：原 `ApiResponse.success/paginated/empty` 与 `apiError()`。
> 这些函数全仓 0 调用方——实际生效的包装靠 `ApiResponseInterceptor`，Controller 直接 `return`
> 原始对象即可。留着容易被误认为在生效，故清除（见 git 提交「清理死代码」）。

---

### 📁 5. 响应拦截器

**文件:** `backend/src/common/interceptors/api-response.interceptor.ts`

**工作原理：**
- ✅ **全局注册**（已在 `main.ts` 中配置）
- ✅ **自动检测重复包装**（已包装过的跳过处理）
- ✅ **提取 traceId** 并写入响应
- ✅ **成功码固定为 `200`**（不是旧的 `0`）

**旧的 `response.interceptor.ts`（成功码 0）已删除**，不要再引用。

**Controller 无需任何改动：**
```typescript
@Controller('products')
export class ProductController {
  @Get()
  list() {
    return this.service.findAll();
    // ✅ 自动被包装成统一格式！
  }
}
```

---

### 📁 6. 旧兼容层 `business.ts`（已删除）

**文件:** ~~`backend/src/common/utils/business.ts`~~ ❌ **已删除**

```typescript
// ❌ 已经不能这样写了（会直接编译报错）
import { Errors } from '../common/utils/business';
throw Errors.stockLow();
```

**旧码 → 新码对照（数字全都变了，不要记旧数字）：**

| 旧用法 | 旧码 | 新码 | ⚠️ 注意 |
|---|---|---|---|
| `Errors.authFail()` | 10004 | `JWT_INVALID` 20001 | 旧 10004 在新体系里是 `NOT_FOUND`（资源不存在） |
| `Errors.noPermission()` | 10005 | `PERMISSION_DENIED` 21001 | 旧 10005 在新体系里是 `CONFLICT`（资源冲突） |
| `Errors.stockLow()` | 30003 | `STOCK_INSUFFICIENT` 32003 | — |
| `Errors.orderNotFound()` | 40001 | `ORDER_NOT_FOUND` 31001 | 旧 40001 在新体系里是 `WX_PAY_FAILED`（微信支付失败） |

> ⚠️ **本清单曾写“错误码从数字改为枚举常量（但数值保持一致）”——那是错的。**
> 数值全部变了，而且旧数字在新体系里指向**完全不同的含义**（见上表最后一列）。
> **看旧日志时尤其注意**：旧 `40001` 是“订单不存在”，新 `40001` 是“微信支付失败”，照旧码读日志会完全误判。
>
> **权限工具已搬家**：原 `business.ts` 里的 `isAdmin` 移到 `src/common/utils/permission.ts`。
> **全量迁移已完成**：`src/modules/**` 下旧 `Errors.xxx()` 调用（159 处）已全部改完，无残留。

---

### 📁 7. 主入口更新

**文件:** `backend/src/main.ts`

**变更点：**
```diff
- import { ResponseInterceptor } from './common/interceptors/response.interceptor';
+ import { ApiResponseInterceptor } from './common/interceptors/api-response.interceptor';

  app.useGlobalInterceptors(
-   new ResponseInterceptor(),
+   new ApiResponseInterceptor()  // 统一包装响应格式（成功码 200）
  );
```

> 旧的 `common/interceptors/response.interceptor.ts`（成功码 0）**文件已删除**，全仓无引用。

---

### 📁 8. Common 模块导出

**文件:** `backend/src/common/index.ts`

**当前实际导出（仅两项）：**
```typescript
export * from './enums/error-code.enum';         // ErrorCode 枚举
export * from './exceptions/biz-error.exception'; // BizError 类
```

**导入简化：**
```typescript
// ✅ 一行搞定（这两个都在 index 里）
import { BizError, ErrorCode } from '../common';
```

> ⚠️ `AllExceptionsFilter` **没有**被 index 导出（以前本文档示例写错了）。它只在 `main.ts` 里
> 按完整路径 `import { AllExceptionsFilter } from './common/filters/all-exceptions.filter'` 使用。

---

## 📋 下一步建议

### 🟢 **立即可以做的事**

1. **重启后端服务测试**
   ```bash
   docker compose restart app
   docker compose logs -f app
   ```

2. **尝试调用一个接口验证响应格式**
   ```bash
   # 前端调试
   curl -v http://localhost:3000/api/v1/products  # 查看响应头

   # 或使用 Postman 测试一个报错场景
   # 例如：请求不存在的商品 ID
   GET /api/v1/products/999999
   ```

   **预期响应：**
   ```json
   {
     "code": 32001,
     "message": "商品不存在",
     "data": null,
     "traceId": "xxx"
   }
   ```

### 🟡 **短期优化（本周内）**

1. **补充缺失的错误码**
   - 检查是否有未覆盖的业务场景
   - 在 error-code.enum.ts 中添加新码点

> ✅ 已完成（不再需做）：旧 `throw new Error` / `HttpException` 已清零；
> `order.service.ts` / `payment.service.ts` / `stock.service.ts` 等高频模块已全量迁移。
> 自查命令见 GUIDE 文档“如何自查还有没有漏网的”。

### 🔵 **中期计划（本月内）**

1. **生成 Swagger 文档**
   - 集成 @nestjs/swagger
   - 为每个接口标注可能抛出的错误码
   - 前端可在线查表查看错误码含义

2. **前端对接统一处理**
   - 小程序端：axios 拦截器统一捕获错误码
   - Admin 后台：统一错误提示框

3. **监控告警配置**
   - 统计各错误码出现频率
   - 设置阈值触发告警（如 ORDER_STATUS_INVALID > 100/hour）

---

## 🎯 关键收益对比

| 指标 | 改造前 | 改造后 |
|------|--------|--------|
| **错误码规范** | ❌ 混乱（数字随意） | ✅ 74 个预定义码点（无重复值） |
| **前端对接成本** | ❌ 每接口单独处理 | ✅ 一套逻辑通吃 |
| **问题定位效率** | ❌ 需翻代码找原因 | ✅ traceId 秒级追踪 |
| **运维监控** | ❌ 无法聚合统计 | ✅ 按错误码分类报表 |
| **团队开发效率** | ❌ 新人上手慢 | ✅ 有文档和速查表 |

---

## 📞 快速查询手册

### 查找某个错误码的含义

```bash
grep -A1 "STOCK_INSUFFICIENT" backend/src/common/enums/error-code.enum.ts
```

### 查看所有业务相关错误码

```bash
grep -E "(PRODUCT_|ORDER_|COUPON_|MEMBER_)" backend/src/common/enums/error-code.enum.ts
```

### 找到具体哪个服务里抛出了这个错误

```bash
grep -r "ErrorCode.STOCK_INSUFFICIENT" backend/src/modules/
```

---

## ✨ 特别提示

1. **迁移已全部完成，全仓只剩一种写法**
   - ✅ 一律用 `new BizError(ErrorCode.你要的那个码, '提示语')`
   - ❌ `Errors.xxx()` **已不存在**（`business.ts` 已删），写了会直接编译报错

2. **⚠️ 前端（小程序/后台）必须同步修改——不是“后端改完就好”**
   - 成功码 `0` → `200`；未登录 `10004` → `20001`。客户端靠这些码判断成败，
     **后端单方面改完而客户端没跟上，顾客端会把所有成功响应判为失败**（下单/查单/地址全线失效）。
   - 所以 **backend 与 miniprogram/admin 必须同批上线**（与 `生产部署方案.md` 里
     “后端和收银台必须同批上线”同一个道理）。
   - 本清单曾写“前端无需修改接口调用方式”——**那是错的，已更正**。
   - 契约由 `backend/test/api-contract.e2e-spec.ts` 守着，谁单方面改码，CI 会当场变红。

3. **有问题随时找我**
   - 详细指南：`backend/src/common/GUIDE_MIGRATION_TO_ERROR_CODE.md`
   - 错误码速查：见上面表格
   - 代码实例：参考本清单中的使用示例

---

这套体系已搭建并全量迁移完毕。**上线时请记住：backend 和客户端必须一起发**。