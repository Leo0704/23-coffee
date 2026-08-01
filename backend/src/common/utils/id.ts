import { customAlphabet } from 'nanoid';
import * as crypto from 'crypto';

const ALPHA = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const nanoid = customAlphabet(ALPHA, 8);
const orderRand = customAlphabet('0123456789', 6);

export function genInvitationCode(): string {
  return nanoid(8);
}

// 订单号：OK + 年月日 + 时分秒 + 6位随机数（共 22 位，含随机后缀避免高并发撞单）
export function genOrderNo(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const hms = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
  return `OK${ymd}${hms}${orderRand()}`;
}

// 取货码：加密安全随机 4 位数（防用 Math.random 可枚举）
export function genPickupCode(): string {
  return String(crypto.randomInt(1000, 10000));
}