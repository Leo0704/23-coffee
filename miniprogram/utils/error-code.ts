/**
 * 小程序侧的业务错误码常量 —— 与后端 backend/src/common/enums/error-code.enum.ts 同名同值。
 *
 * 为什么要有这个文件：页面里直接写魔法数字（如 `code === 20002`），后端改号或前端写错号
 * 都不会有任何提示。已发生过的真实事故：绑手机号引导判的是 20002（那是 JWT_EXPIRED），
 * 而后端抛的是 22004（PHONE_VERIFICATION_FAILED）——于是"请先绑定手机号"的引导永远不触发，
 * 用户只看到"登录已过期"并被踢到个人页。
 *
 * 用 `ERR.PHONE_VERIFICATION_FAILED` 而不是裸数字，配合 scripts/check-contract-drift.mjs
 * 的 R5 规则：这里声明的每一个名字与数值，必须在后端枚举里同名同值存在，否则 CI 直接红。
 */
export const ERR = {
  // ── 系统级（1xxxx）──
  BAD_REQUEST: 10001,
  UNAUTHORIZED: 10002,
  FORBIDDEN: 10003,
  NOT_FOUND: 10004,
  CONFLICT: 10005,
  TOO_MANY_REQUESTS: 10006,
  INTERNAL_SERVER_ERROR: 10007,

  // ── 认证授权（2xxxx）──
  JWT_INVALID: 20001,
  JWT_EXPIRED: 20002,
  JWT_MALFORMED: 20003,
  PERMISSION_DENIED: 21001,
  PHONE_VERIFICATION_FAILED: 22004,

  // ── 业务校验（3xxxx）──
  ORDER_NOT_FOUND: 31001,
} as const;

export type ErrCode = (typeof ERR)[keyof typeof ERR];
