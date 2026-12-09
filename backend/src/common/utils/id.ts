import * as crypto from 'crypto';

// 等价 nanoid.customAlphabet：crypto 安全随机 + 指定字符表。
// （nanoid v4+ 是纯 ESM 包，Jest/ts-jest 直接 import 会挂，故用内置 crypto 自实现，行为一致）
function customAlphabet(alphabet: string, size: number) {
  return (n?: number) => {
    const len = n ?? size;
    let out = '';
    while (out.length < len) {
      const bytes = crypto.randomBytes(len);
      for (let i = 0; i < bytes.length && out.length < len; i++) {
        out += alphabet[bytes[i] % alphabet.length];
      }
    }
    return out;
  };
}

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

// 合并支付组号：G + 时间戳 + 随机，作微信支付 out_trade_no（一组一次付）
export function genGroupNo(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const hms = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
  return `G${ymd}${hms}${orderRand()}`;
}

export function genRechargeNo(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const hms = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
  return `R${ymd}${hms}${orderRand()}`;
}

// 取餐码：加密安全随机 6 位数（防用 Math.random 可枚举；
// 4 位在一天几十单时撞码概率约 5%，撞码会让店员拿错袋子，所以拉长到 6 位）
export function genPickupCode(): string {
  return String(crypto.randomInt(100000, 1000000));
}

/** 到店（自提/堂食）付钱后才发码；外卖对地址，不发号。deliveryType 2 = 配送 */
export function pickupCodeOnPay(deliveryType: number): string {
  return Number(deliveryType) === 2 ? '' : genPickupCode();
}