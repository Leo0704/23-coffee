import { BadRequestException, UnauthorizedException, ForbiddenException, NotFoundException, HttpException } from '@nestjs/common';

export class BizError extends HttpException {
  constructor(code: number, message: string) {
    // 业务错误返回 4xx 状态码（body 结构不变，前端按 code 判断），让监控/网关能区分成功与失败
    super({ code, message }, 400);
  }
}

export const Errors = {
  systemBusy: () => new BizError(10000, '网络开小差了'),
  paramInvalid: (msg = '请检查输入') => new BizError(10001, msg),
  authFail: () => new BizError(10004, '请重新登录'),
  noPermission: () => new BizError(10005, '没有权限'),
  wxLoginFail: () => new BizError(20001, '微信登录失败'),
  phoneNotAuth: () => new BizError(20002, '请先授权手机号'),
  phoneFormat: () => new BizError(20003, '手机号格式错误'),
  productOff: () => new BizError(30001, '该商品已下架'),
  capacityFull: () => new BizError(30002, '当天接满啦'),
  stockLow: () => new BizError(30003, '库存不足'),
  capacityClosed: () => new BizError(30004, '烘焙师休息中'),
  bookTooShort: (h: number) => new BizError(30005, `这款需要提前 ${h} 小时预订哦`),
  orderNotFound: () => new BizError(40001, '订单不存在'),
  orderStatus: () => new BizError(40002, '订单状态错误'),
  payFail: () => new BizError(40003, '支付失败'),
  refundAmount: () => new BizError(40004, '退款金额超限'),
  refundExpired: () => new BizError(40005, '已超过退款时限'),
  outOfRange: () => new BizError(50002, '超出配送范围'),
  contentAudit: () => new BizError(60001, '内容审核不通过'),
  couponUsed: () => new BizError(60002, '优惠券已使用'),
  couponExpired: () => new BizError(60003, '优惠券已过期'),
  lotteryDone: () => new BizError(60004, '抽奖机会用完啦，下单就能获得新机会'),
  wxApiError: () => new BizError(90001, '微信接口异常'),
  dbError: () => new BizError(90002, '数据库异常'),
};

export const BadRequest = (msg = '请检查输入') => new BadRequestException({ code: 10001, message: msg });
export const Unauthorized = (msg = '请重新登录') => new UnauthorizedException({ code: 10004, message: msg });
export const Forbidden = (msg = '没有权限') => new ForbiddenException({ code: 10005, message: msg });
export const NotFound = (msg = '资源不存在') => new NotFoundException({ code: 10004, message: msg });
/**
 * 判断当前用户是否为管理员。
 * 自用单管理员模式：仅 role === 2 为管理员。
 */
export const isAdmin = (u: any): boolean => !!u && u.role === 2;

export { BadRequestException, UnauthorizedException, ForbiddenException, NotFoundException };