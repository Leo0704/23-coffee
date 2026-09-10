/**
 * 统一错误码体系
 * 
 * 编码规则：
 * - 1xxxx: 系统级异常（基础设施问题）
 *   - 10xxx: 网络与 HTTP 错误
 *   - 11xxx: 数据库相关
 *   - 12xxx: 缓存/Redis 相关
 *   - 13xxx: 文件系统相关
 * - 2xxxx: 认证授权类
 *   - 20xxx: JWT/令牌错误
 *   - 21xxx: 权限不足
 *   - 22xxx: 账号安全
 * - 3xxxx: 业务校验失败（用户可修正）
 *   - 30xxx: 参数校验
 *   - 31xxx: 订单/支付
 *   - 32xxx: 商品/库存
 *   - 33xxx: 会员/优惠券
 *   - 34xxx: 积分/余额
 *   - 35xxx: 原材料/耗材
 *   - 36xxx: 店铺/配送
 * - 4xxxx: 第三方服务
 *   - 40xxx: 微信支付
 *   - 41xxx: 短信/通知
 * - 9xxxx: 未知异常
 */

export enum ErrorCode {
  // ========== 系统级异常 (1xxxx) ==========
  /** HTTP 状态码映射 */
  BAD_REQUEST = 10001,           // 请求参数错误
  UNAUTHORIZED = 10002,          // 未授权访问
  FORBIDDEN = 10003,             // 禁止访问
  NOT_FOUND = 10004,             // 资源不存在
  CONFLICT = 10005,              // 资源冲突
  TOO_MANY_REQUESTS = 10006,     // 请求过于频繁
  INTERNAL_SERVER_ERROR = 10007, // 服务器内部错误

  /** 数据库相关 */
  DATABASE_QUERY = 11001,        // 数据库查询失败
  DATABASE_CONSTRAINT = 11002,   // 数据库约束违反（如唯一索引）
  DATABASE_NOT_FOUND = 11003,    // 数据库记录不存在

  /** Redis 相关 */
  REDIS_CONNECTION = 12001,      // Redis 连接失败
  REDIS_OPERATION = 12002,       // Redis 操作失败

  /** 文件相关 */
  FILE_UPLOAD = 13001,           // 文件上传失败
  FILE_NOT_FOUND = 13002,        // 文件不存在
  FILE_DELETE = 13003,           // 文件删除失败

  // ========== 认证授权类 (2xxxx) ==========
  /** JWT 令牌 */
  JWT_INVALID = 20001,           // JWT 令牌无效
  JWT_EXPIRED = 20002,           // JWT 令牌过期
  JWT_MALFORMED = 20003,         // JWT 格式错误

  /** 权限 */
  PERMISSION_DENIED = 21001,     // 权限不足
  ADMIN_REQUIRED = 21002,        // 需要管理员权限

  /** 账号 */
  ACCOUNT_LOCKED = 22001,        // 账号已锁定
  PASSWORD_WRONG = 22002,        // 密码错误
  ACCOUNT_NOT_FOUND = 22003,     // 账号不存在
  PHONE_VERIFICATION_FAILED = 22004, // 手机验证失败

  // ========== 业务校验失败 (3xxxx) ==========
  /** 参数校验 */
  VALIDATION_ERROR = 30001,      // 参数校验失败
  DUPLICATE_DATA = 30002,        // 数据重复

  /** 订单/支付 */
  ORDER_NOT_FOUND = 31001,       // 订单不存在
  ORDER_STATUS_INVALID = 31002,  // 订单状态不允许此操作
  ORDER_EXPIRED = 31003,         // 订单已过期
  PAYMENT_NOT_FOUND = 31004,     // 支付记录不存在
  PAYMENT_PENDING = 31005,       // 支付进行中
  PAYMENT_FAILED = 31006,        // 支付失败
  PAYMENT_REFUNDED = 31007,      // 订单已退款
  GROUP_ORDER_INCOMPLETE = 31008, // 合并单部分未付款
  DELIVERY_TIME_UNAVAILABLE = 31009, // 取货时间不可用

  /** 商品/库存 */
  PRODUCT_NOT_FOUND = 32001,     // 商品不存在
  PRODUCT_INACTIVE = 32002,      // 商品已下架
  STOCK_INSUFFICIENT = 32003,    // 库存不足
  STOCK_LOCKED = 32004,          // 库存已被锁定
  SPEC_NOT_SUPPORTED = 32005,    // 规格不支持
  DAILY_QUOTA_EXCEEDED = 32006,  // 超过日销量限制
  CATEGORY_NOT_FOUND = 32007,    // 分类不存在

  /** 会员/优惠券 */
  MEMBER_NOT_FOUND = 33001,      // 会员不存在
  COUPON_NOT_FOUND = 33002,      // 优惠券不存在
  COUPON_UNAVAILABLE = 33003,    // 优惠券不可用
  COUPON_EXPIRED = 33004,        // 优惠券已过期
  COUPON_LIMIT_REACHED = 33005,  // 优惠券领取已达上限
  COUPON_ALREADY_USED = 33006,   // 优惠券已使用
  MEMBERSHIP_LEVEL_TOO_LOW = 33007, // 会员等级不足
  RECHARGE_TIER_NOT_FOUND = 33008, // 充值档位不存在

  /** 积分/余额 */
  POINTS_INSUFFICIENT = 34001,   // 积分不足
  BALANCE_INSUFFICIENT = 34002,  // 余额不足
  POINTS_TRANSACTION_FAILED = 34003, // 积分操作失败
  RECHARGE_ORDER_INVALID = 34004, // 充值订单无效

  /** 原材料/耗材 */
  MATERIAL_NOT_FOUND = 35001,    // 耗材不存在
  MATERIAL_STOCK_INSUFFICIENT = 35002, // 库存原料不足
  MATERIAL_ALERT = 35003,        // 原料接近警戒线
  PRODUCT_MATERIAL_NOT_CONFIGURED = 35004, // 商品未配置配方

  /** 店铺/配送 */
  SHOP_CLOSED = 36001,           // 店铺已关闭
  SHOP_OUT_OF_SERVICE = 36002,   // 店铺休息中
  DELIVERY_ADDRESS_INVALID = 36003, // 配送地址超出范围
  DELIVERY_MIN_AMOUNT_NOT_MET = 36004, // 未达到起送金额
  CAPACITY_CLOSED = 36005,       // 今日产能已关闭
  CAPACITY_EXCEEDED = 36006,     // 超过当日产能限制

  // ========== 第三方服务 (4xxxx) ==========
  /** 微信支付 */
  WX_PAY_FAILED = 40001,         // 微信支付失败
  WX_PAY_CANCELLED = 40002,      // 微信支付取消
  WX_PAY_CALLBACK_INVALID = 40003, // 支付回调验证失败
  WX_REFUND_FAILED = 40004,      // 微信退款失败
  WX_CERTIFICATE_REQUIRED = 40005, // 需要商户证书
  WX_APPID_INVALID = 40006,      // 小程序 AppID 无效
  WX_SESSION_KEY_ERROR = 40007,  // 微信会话密钥获取失败

  /** 通知服务 */
  SMS_SEND_FAILED = 41001,       // 短信发送失败
  SMS_VERIFY_FAILED = 41002,     // 短信验证码验证失败
  PUSH_FAILED = 41003,           // 推送通知失败
}

// 错误码到消息的默认映射
export const ERROR_MESSAGES: Record<number, string> = {
  // 系统级
  [ErrorCode.BAD_REQUEST]: '请求参数错误',
  [ErrorCode.UNAUTHORIZED]: '未授权访问',
  [ErrorCode.FORBIDDEN]: '禁止访问',
  [ErrorCode.NOT_FOUND]: '资源不存在',
  [ErrorCode.CONFLICT]: '资源冲突',
  [ErrorCode.TOO_MANY_REQUESTS]: '请求过于频繁，请稍后重试',
  [ErrorCode.INTERNAL_SERVER_ERROR]: '服务器内部错误，请联系管理员',

  // 数据库
  [ErrorCode.DATABASE_QUERY]: '数据库查询失败',
  [ErrorCode.DATABASE_CONSTRAINT]: '数据已存在或违反约束',
  [ErrorCode.DATABASE_NOT_FOUND]: '记录不存在',

  // Redis
  [ErrorCode.REDIS_CONNECTION]: '缓存服务暂时不可用',
  [ErrorCode.REDIS_OPERATION]: '缓存操作失败',

  // 文件
  [ErrorCode.FILE_UPLOAD]: '文件上传失败',
  [ErrorCode.FILE_NOT_FOUND]: '文件不存在',
  [ErrorCode.FILE_DELETE]: '文件删除失败',

  // JWT
  [ErrorCode.JWT_INVALID]: '登录凭证无效',
  [ErrorCode.JWT_EXPIRED]: '登录已过期，请重新登录',
  [ErrorCode.JWT_MALFORMED]: '登录凭证格式错误',

  // 权限
  [ErrorCode.PERMISSION_DENIED]: '没有权限执行此操作',
  [ErrorCode.ADMIN_REQUIRED]: '需要管理员权限',

  // 账号
  [ErrorCode.ACCOUNT_LOCKED]: '账号已被锁定，请联系客服',
  [ErrorCode.PASSWORD_WRONG]: '密码错误',
  [ErrorCode.ACCOUNT_NOT_FOUND]: '账号不存在',
  [ErrorCode.PHONE_VERIFICATION_FAILED]: '手机号验证失败',

  // 业务
  [ErrorCode.VALIDATION_ERROR]: '参数填写有误',
  [ErrorCode.DUPLICATE_DATA]: '该数据已存在',

  // 订单
  [ErrorCode.ORDER_NOT_FOUND]: '订单不存在',
  [ErrorCode.ORDER_STATUS_INVALID]: '当前订单状态无法执行此操作',
  [ErrorCode.ORDER_EXPIRED]: '订单已过期',
  [ErrorCode.PAYMENT_NOT_FOUND]: '支付记录不存在',
  [ErrorCode.PAYMENT_PENDING]: '支付正在进行中，请稍候',
  [ErrorCode.PAYMENT_FAILED]: '支付失败，请重试',
  [ErrorCode.PAYMENT_REFUNDED]: '订单已完成退款',
  [ErrorCode.GROUP_ORDER_INCOMPLETE]: '有订单尚未完成支付',
  [ErrorCode.DELIVERY_TIME_UNAVAILABLE]: '选择的取货时间不可用',

  // 商品
  [ErrorCode.PRODUCT_NOT_FOUND]: '商品不存在',
  [ErrorCode.PRODUCT_INACTIVE]: '商品已下架',
  [ErrorCode.STOCK_INSUFFICIENT]: '库存不足',
  [ErrorCode.STOCK_LOCKED]: '库存正在被处理',
  [ErrorCode.SPEC_NOT_SUPPORTED]: '不支持的规格',
  [ErrorCode.DAILY_QUOTA_EXCEEDED]: '已超过今日最大购买数量',
  [ErrorCode.CATEGORY_NOT_FOUND]: '分类不存在',

  // 会员
  [ErrorCode.MEMBER_NOT_FOUND]: '会员信息不存在',
  [ErrorCode.COUPON_NOT_FOUND]: '优惠券不存在',
  [ErrorCode.COUPON_UNAVAILABLE]: '优惠券暂不可用',
  [ErrorCode.COUPON_EXPIRED]: '优惠券已过期',
  [ErrorCode.COUPON_LIMIT_REACHED]: '优惠券领取次数已达上限',
  [ErrorCode.COUPON_ALREADY_USED]: '您已使用过该优惠券',
  [ErrorCode.MEMBERSHIP_LEVEL_TOO_LOW]: '会员等级不足',
  [ErrorCode.RECHARGE_TIER_NOT_FOUND]: '充值档位不存在',

  // 积分
  [ErrorCode.POINTS_INSUFFICIENT]: '积分不足',
  [ErrorCode.BALANCE_INSUFFICIENT]: '余额不足',
  [ErrorCode.POINTS_TRANSACTION_FAILED]: '积分操作失败',
  [ErrorCode.RECHARGE_ORDER_INVALID]: '充值订单无效',

  // 耗材
  [ErrorCode.MATERIAL_NOT_FOUND]: '耗材不存在',
  [ErrorCode.MATERIAL_STOCK_INSUFFICIENT]: '制作原料不足',
  [ErrorCode.MATERIAL_ALERT]: '原料库存低于警戒线',
  [ErrorCode.PRODUCT_MATERIAL_NOT_CONFIGURED]: '商品配方配置缺失',

  // 店铺
  [ErrorCode.SHOP_CLOSED]: '店铺已打烊',
  [ErrorCode.SHOP_OUT_OF_SERVICE]: '店铺不在营业时间内',
  [ErrorCode.DELIVERY_ADDRESS_INVALID]: '配送地址超出覆盖范围',
  [ErrorCode.DELIVERY_MIN_AMOUNT_NOT_MET]: '未达到起送金额',
  [ErrorCode.CAPACITY_CLOSED]: '今日产能已关闭',
  [ErrorCode.CAPACITY_EXCEEDED]: '已超过当日产能限制',

  // 微信
  [ErrorCode.WX_PAY_FAILED]: '微信支付失败',
  [ErrorCode.WX_PAY_CANCELLED]: '支付已取消',
  [ErrorCode.WX_PAY_CALLBACK_INVALID]: '支付回调验证失败',
  [ErrorCode.WX_REFUND_FAILED]: '微信退款失败',
  [ErrorCode.WX_CERTIFICATE_REQUIRED]: '商户证书配置缺失',
  [ErrorCode.WX_APPID_INVALID]: '小程序 AppID 配置错误',
  [ErrorCode.WX_SESSION_KEY_ERROR]: '微信登录信息获取失败',

  // 通知
  [ErrorCode.SMS_SEND_FAILED]: '短信发送失败',
  [ErrorCode.SMS_VERIFY_FAILED]: '验证码验证失败',
  [ErrorCode.PUSH_FAILED]: '推送通知失败',
};

/**
 * 错误码分类枚举（用于文档生成或管理后台展示）
 */
export enum ErrorCodeCategory {
  SYSTEM = 'system',       // 系统级
  AUTH = 'auth',           // 认证授权
  BUSINESS = 'business',   // 业务逻辑
  THIRD_PARTY = 'third_party', // 第三方服务
}
