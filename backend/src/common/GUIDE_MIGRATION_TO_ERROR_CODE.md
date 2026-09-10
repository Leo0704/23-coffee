# 统一错误码体系 - 使用与迁移指南

## ⚠️ 破坏性变更（第一步必读）

这次迁移**改了对外报文格式**，不是内部重构。两端必须同批上线：

| 项 | 旧契约 | 新契约 |
|---|---|---|
| 成功 | `code: 0` | `code: 200` |
| 未登录 / 登录过期 | `code: 10004` | 认证类码 `10002` / `20001` / `20002` / `20003` |

**为什么必须同批**：小程序 `miniprogram/services/api.ts` 写死“成功 === 200”；后端单独改完、
小程序没跟上，顾客端会把**所有成功响应判为失败**（下单、查订单、看收货地址全线失效）。
本项目已有同类教训——`生产部署方案.md` 里记的“后端和收银台页面必须同批上线”是同一个坑。

守这条契约的测试：`backend/test/api-contract.e2e-spec.ts`（谁单方面改契约，CI 会当场变红）。

## 📋 目录

1. [破坏性变更](#️-破坏性变更第一步必读)
2. [快速开始](#快速开始)
3. [错误码规范](#错误码规范)
4. [使用方法](#使用方法)
5. [迁移路线](#迁移路线)
6. [最佳实践](#最佳实践)

---

## 🚀 快速开始

### ✅ **唯一方式**

```typescript
import { BizError, ErrorCode } from '../common';

// 抛出异常：BizError(code, message?, data?)
throw new BizError(ErrorCode.STOCK_INSUFFICIENT);                      // 用枚举默认文案“库存不足”
throw new BizError(ErrorCode.STOCK_INSUFFICIENT, '该商品今日已卖完');   // ✅ 推荐：给顾客看得懂的话
throw new BizError(ErrorCode.PRODUCT_NOT_FOUND, '商品不存在', { productId: 123 }); // 第 3 参仅调试用

// 返回成功响应（会自动包装）
return { products: [...] }; 
// ↓ 自动变成
// { code: 200, message: 'success', data: { products: [...] }, traceId: '...' }
```

> ⚠️ **第二个参数是「提示语」，不是「数据」**。不传就用枚举里的通用文案（如“参数填写有误”）——
> 顾客看到的就是这句，所以业务校验务必自己传一句具体的话。

### ❌ 旧的 `Errors` 工具类已下线

`src/common/utils/business.ts` 已删除，`Errors.xxx()` **不再可用**（迁移收尾时已全部改完，
旧的 `import { Errors } from '../common/utils/business'` 会直接编译报错）。
枚举不够用时看 [Q3](#q3-如果我的错误不在枚举里怎么办)。

---

## 📊 错误码规范

### 编码规则

| 范围 | 分类 | 说明 |
|------|------|------|
| 1xxxx | 系统级异常 | HTTP/数据库/缓存/文件等基础设施问题 |
| 2xxxx | 认证授权类 | JWT/权限/账号安全 |
| 3xxxx | 业务校验失败 | 参数/订单/商品/会员等业务逻辑错误 |
| 4xxxx | 第三方服务 | 微信支付/短信通知等外部依赖 |
| 9xxxx | 未知异常 | 未分类的底层错误 |

### 核心错误码速查表

#### 🟢 业务常用（最频繁）

```typescript
// 参数校验
VALIDATION_ERROR = 30001      // "参数填写有误"

// 资源不存在
PRODUCT_NOT_FOUND = 32001     // "商品不存在"
ORDER_NOT_FOUND = 31001       // "订单不存在"
CATEGORY_NOT_FOUND = 32007    // "分类不存在"

// 状态错误
PRODUCT_INACTIVE = 32002      // "商品已下架"
STOCK_INSUFFICIENT = 32003    // "库存不足"
ORDER_STATUS_INVALID = 31002  // "当前订单状态无法执行此操作"

// 权限
PERMISSION_DENIED = 21001     // "没有权限执行此操作"
JWT_INVALID = 20001           // "登录凭证无效"
JWT_EXPIRED = 20002           // "登录已过期，请重新登录"
```

#### 🔵 会员相关

```typescript
MEMBER_NOT_FOUND = 33001
COUPON_NOT_FOUND = 33002
COUPON_UNAVAILABLE = 33003
COUPON_EXPIRED = 33004
POINTS_INSUFFICIENT = 34001
BALANCE_INSUFFICIENT = 34002
```

#### 🟠 支付相关

```typescript
PAYMENT_FAILED = 31006
PAYMENT_PENDING = 31005
WX_PAY_FAILED = 40001
GROUP_ORDER_INCOMPLETE = 31008
```

#### 🔴 原材料/耗材

```typescript
MATERIAL_STOCK_INSUFFICIENT = 35002
PRODUCT_MATERIAL_NOT_CONFIGURED = 35004
```

---

## 🛠 使用方法

### 1️⃣ 在 Service 中抛出异常

```typescript
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';

@Injectable()
export class OrderService {
  constructor(private prisma: PrismaService) {}

  async createOrder(userId: number, dto: CreateOrderDto) {
    // ✅ 检查商品是否存在
    const product = await this.prisma.product.findUnique({ where: { id: dto.productId } });
    if (!product) {
      throw new BizError(ErrorCode.PRODUCT_NOT_FOUND);
      // ❌ 不要这样写：throw new Error('商品不存在');
    }

    // ✅ 检查库存
    if (product.stock < dto.quantity) {
      throw new BizError(ErrorCode.STOCK_INSUFFICIENT, `只剩 ${product.stock} 件了`);
      // ❌ 不要这样写：throw new HttpException('库存不足', 400);
    }

    // ✅ 带附加数据（第 3 参只进日志/排查，不展示给顾客）
    try {
      await this.prisma.order.create({ /* ... */ });
    } catch (error) {
      // 记录详细日志，但只向用户展示友好提示
      throw new BizError(ErrorCode.INTERNAL_SERVER_ERROR, '下单失败，请稍后再试', { productId: product.id });
    }
  }
}
```

### 2️⃣ Controller 中无需处理异常（拦截器自动包装）

```typescript
import { Controller, Get, Post, Body, Param } from '@nestjs/common';
import { OrderService } from './order.service';

@Controller('orders')
export class OrderController {
  constructor(private orderService: OrderService) {}

  @Post()
  create(@Body() dto: CreateOrderDto) {
    // ✅ 直接 return 结果，ApiResponseInterceptor 会自动包装
    return this.orderService.createOrder(userId, dto);

    // ↓ 自动变成：
    // { code: 200, message: 'success', data: { /* 订单详情 */, traceId: '...' }}
  }

  @Get(':id')
  detail(@Param('id') id: number) {
    const order = this.orderService.getOrderDetail(id);

    if (!order) {
      // ❌ 不要这样返回错误对象
      // return { code: 31001, message: '订单不存在' };

      // ✅ 应该用 BizError 抛出
      throw new BizError(ErrorCode.ORDER_NOT_FOUND);
    }

    return order;
  }
}
```

### 3️⃣ 前端对接示例（微信开发者工具/React Admin）

```typescript
// 统一的请求拦截器（以 Axios 为例）
import axios from 'axios';

const apiClient = axios.create({ baseURL: '/api/v1' });

// 请求前添加 token
apiClient.interceptors.request.use(config => {
  const token = localStorage.getItem('token');
  config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// 响应拦截器
apiClient.interceptors.response.use(
  response => {
    const { code, message, data, traceId } = response.data;

    console.log('traceId:', traceId); // 全链路追踪

    if (code === 200) {
      return data; // 直接返回 data
    }

    // 弹出错误提示
    showMessage(message);
    return Promise.reject(new Error(message));
  },
  error => {
    // 网络错误或 5xx 服务器错误
    console.error('API 请求失败:', error);
    showMessage(error.message || '网络开小差了');
  }
);

// 使用示例
async function createOrder() {
  try {
    const orderData = await apiClient.post('/orders', { /* ... */ });
    // orderData 已经是解包后的实际数据
    console.log(orderData.totalAmount);
  } catch (error) {
    // 这里捕获的是错误消息
    console.error(error.message); // 如 "库存不足"
  }
}
```

---

## 🔄 迁移路线

### 实际完成情况：全量迁移已收尾

**框架层**
- ✅ `BizError` 类（自动 HTTP 状态码映射）+ `ErrorCode` 枚举（78 个码）
- ✅ 全局异常过滤器 `AllExceptionsFilter` 支持 `BizError`
- ✅ 统一响应拦截器 `ApiResponseInterceptor`（成功码 200）
- ✅ 旧的 `ResponseInterceptor` / `business.ts` / `Errors` **均已删除**，无兼容层

**业务层**：`src/modules/**` 下的旧 `Errors.xxx()` 调用已 **159 处全部迁移完毕**，已无残留。

**权限工具搬家**：原 `business.ts` 里的 `isAdmin` 搬到 `src/common/utils/permission.ts`。

### 🔍 迁移中真实踩过的坑（后来者必看）

这两类错误都**能编译通过、但线上会出错**，是机械替换最容易漏的：

**坑 1：条件判断被弄丢（后果最严重）**
```typescript
// ❌ 替换后 if 不见了 —— 每一单都报“库存不足”，顾客一单也付不出去
const ok = await this.stock.deductInTx(tx, si.productId, si.qty, 'order-deduct');
throw new BizError(ErrorCode.STOCK_INSUFFICIENT);

// ✅ 正确：条件必须保留
if (!ok) throw new BizError(ErrorCode.STOCK_INSUFFICIENT);
```
迁移后请用 `git diff` 逐个扫“带 `if` 的 throw”行，确认条件没丢。

**坑 2：第二参数语义变化 —— 顾客看到的提示被吞掉**
`BizError` 的签名是 `(code, message?, data?)`。把旧写法 `Errors.paramInvalid('中文提示')` 机械翻译成
`new BizError(CODE, '中文提示')` 是对的；但如果错译成 `new BizError(CODE, { ... })`，
对象会被当成 message，顾客看到的就是枚举里的通用文案（如“参数填写有误”）。

### 如何自查还有没有漏网的？

```bash
# ① 还有没有旧的错误工具类引用（应为 0）
grep -rn "utils/business" backend/src --include="*.ts"
# ② 绕过全局过滤器、自己写响应体的地方（中间件/拦截器）——这里的 code 要手动对齐契约
grep -rn "res\.\(status\)\?\.json(.*code:" backend/src --include="*.ts"
# ③ 原生 Error / HttpException（应为 0）
grep -rn "throw new Error\|throw new HttpException" backend/src/modules --include="*.ts"
```

---

## 💡 最佳实践

### ✅ DO: 正确做法

1. **优先使用统一的 BizError**
   ```typescript
   throw new BizError(ErrorCode.VALIDATION_ERROR);
   ```

2. **利用自动状态码映射**
   ```typescript
   throw new BizError(ErrorCode.JWT_EXPIRED);
   // 不需要手动指定 401
   ```

3. **传附加数据（第 3 参，仅排查用）**
   ```typescript
   throw new BizError(
     ErrorCode.CATEGORY_NOT_FOUND,
     '分类不存在，请刷新后重选',
     { availableCategories: [...], requiredLevel: 2 }
   );
   ```

4. **记录错误时保留完整上下文**
   ```typescript
   logger.error(`[${traceId}] 订单创建失败`, error.stack);
   ```

### ❌ DON'T: 错误做法

1. ❌ **不要再用原生 Error**
   ```typescript
   // 糟糕的代码
   throw new Error('库存不足');
   throw new Error('no-claim');  // 无意义

   // 正确写法
   throw new BizError(ErrorCode.STOCK_INSUFFICIENT);
   ```

2. ❌ **不要手动返回错误对象**
   ```typescript
   // 糟糕的代码
   return { code: 31001, message: '订单不存在' };

   // 正确写法
   throw new BizError(ErrorCode.ORDER_NOT_FOUND);
   ```

3. ❌ **不要混合使用多种模式**
   ```typescript
   // 混乱的代码
   if (!order) {
     return { code: 404, msg: '找不到订单' };
   }
   if (stock < 0) {
     throw new Error('库存问题');
   }
   if (expired) {
     throw new HttpException('过期了', 400);
   }

   // 统一写法
   if (!order) throw new BizError(ErrorCode.ORDER_NOT_FOUND);
   if (stock < 0) throw new BizError(ErrorCode.STOCK_INSUFFICIENT);
   if (expired) throw new BizError(ErrorCode.ORDER_EXPIRED);
   ```

### 🎯 特殊情况处理

#### 1. 批量操作错误处理

```typescript
async batchCreateOrders(items: Item[]) {
  const results = [];
  const errors = [];

  for (const item of items) {
    try {
      const order = await this.createOrder(item);
      results.push(order);
    } catch (error) {
      // 收集错误但不中断整个批次
      if (error instanceof BizError) {
        errors.push({
          itemId: item.id,
          code: error.code,
          message: error.message,
        });
      } else {
        // 系统级错误
        logger.error('批量创建订单失败', error);
        throw new BizError(ErrorCode.INTERNAL_SERVER_ERROR);
      }
    }
  }

  return { success: results, failures: errors };
}
```

#### 2. 自定义验证错误详情

```typescript
// DTO 中的字段级验证
class CreateOrderDto implements ValidationPipeOptions {
  @ValidateNested({ each: true })
  @IsArray()
  items: OrderItemDto[];
}

// Service 中处理嵌套错误
validateItems(items: any[]) {
  const invalidItems = [];

  items.forEach((item, index) => {
    if (!item.productId) {
      invalidItems.push({ index, field: 'productId', code: ErrorCode.VALIDATION_ERROR });
    }
  });

  if (invalidItems.length > 0) {
    // 返回详细的字段级错误（提示语在第 2 参，第 3 参留给排查数据）
    throw new BizError(
      ErrorCode.VALIDATION_ERROR,
      '有商品信息不完整，请检查后重试',
      { details: invalidItems }
    );
  }
}
```

---

## 🔍 常见问题 FAQ

### Q1: 为什么要改用 BizError？

**A:** 原来的代码有三种混用的情况：
- `new Error('xxx')` - 无错误码，难定位
- `new HttpException('xxx', 400)` - 消息随意，前端对接不一致
- `return { code: xxx, msg: 'xxx' }` - 结构不统一

**统一后好处：**
- ✅ 所有错误都有标准化错误码
- ✅ 前端只需一套逻辑处理所有接口
- ✅ 运维可通过 traceId 全链路追踪
- ✅ 监控告警可按错误码分类聚合

### Q2: 旧的 Errors 工具类还能用吗？

**A: 不能，已经删了。** `src/common/utils/business.ts` 与 `Errors` 已随迁移收尾下线——
`import { Errors } from '.../utils/business'` 会直接编译报错。一律改用：

```typescript
throw new BizError(ErrorCode.XXX, '给顾客看的那句话');
```

> 📌 **更正**：这份文档曾写“我们做了**完全向后兼容**”，那句话只说对了一半，极易误导：
> - **内部代码层面**：当时旧 `Errors.xxx()` 内部本就是包一层 `BizError`（类型上兼容）。此层现已删除。
> - **对外报文层面：从来没有兼容过**。成功码从 `0` 改成 `200`、未登录从 `10004` 改成 `20001`，
>   对客户端是**破坏性变更**——所以小程序必须跟后端同批上线（见开头“破坏性变更”一节）。

### Q3: 如果我的错误不在枚举里怎么办？

**A:** 两种方案：

**方案 1：使用已有错误码**
```typescript
// 比如“手机号格式错误”，本来就在 VALIDATION_ERROR
throw new BizError(ErrorCode.VALIDATION_ERROR, '手机号格式不正确');
```

**方案 2：扩展 ErrorCode 枚举**
```typescript
// 在 error-code.enum.ts 中添加新码点
enum ErrorCode {
  // ... 现有错误码

  CUSTOMER_CUSTOM_FIELD = 36007,  // 示例：客户自定义字段
}
```

### Q4: 如何追踪某个请求的错误？

**A:** 响应头中有两个关键字段：

```json
HTTP/1.1 400 Bad Request
X-Response-Code: 32003
X-Trace-ID: m8n7k6j5h4g3f2d1
{
  "code": 32003,
  "message": "库存不足",
  "data": null,
  "traceId": "m8n7k6j5h4g3f2d1"
}
```

> 响应头 `x-trace-id` 由 `TraceMiddleware` 统一设置（成功/失败响应都有），与响应体 `traceId` 同源。
> （早期异常过滤器里曾另设一个 `X-Trance-ID`——拼写笔误且与中间件重复，已删除。）

在**后端日志**中也能看到相同 traceId：
```log
[m8n7k6j5h4g3f2d1] POST /api/v1/orders -> 32003 库存不足
```

前端可以用 traceId 联系后端排查问题。

---

## 📞 技术支持

遇到问题或有优化建议？请联系开发团队：
- 错误码缺失：添加到 `backend/src/common/enums/error-code.enum.ts`
- 业务逻辑 bug：查看对应 module 的 service 文件
- 前端对接问题：参考上面的"前端对接示例"部分

---

## 📚 相关文件索引

| 文件 | 作用 |
|------|------|
| [`error-code.enum.ts`](file:///Users/lylyyds/Desktop/23-coffee/backend/src/common/enums/error-code.enum.ts) | 所有错误码定义 |
| [`biz-error.exception.ts`](file:///Users/lylyyds/Desktop/23-coffee/backend/src/common/exceptions/biz-error.exception.ts) | 统一异常类实现 |
| [`all-exceptions.filter.ts`](file:///Users/lylyyds/Desktop/23-coffee/backend/src/common/filters/all-exceptions.filter.ts) | 全局异常处理器 |
| [`api-response.util.ts`](file:///Users/lylyyds/Desktop/23-coffee/backend/src/common/utils/api-response.util.ts) | 统一响应体类型 `ApiPage`（原 ApiResponse 类已删，0 调用方） |
| [`api-response.interceptor.ts`](file:///Users/lylyyds/Desktop/23-coffee/backend/src/common/interceptors/api-response.interceptor.ts) | 响应包装拦截器 |
| [`permission.ts`](file:///Users/lylyyds/Desktop/23-coffee/backend/src/common/utils/permission.ts) | 权限判定 `isAdmin`（原 `business.ts` 拆出） |
| [`api-contract.e2e-spec.ts`](file:///Users/lylyyds/Desktop/23-coffee/backend/test/api-contract.e2e-spec.ts) | 响应码契约守卫测试（小程序 + 管理后台两侧） |

---

最后更新时间：2026-09-10
