// admin 共享工具：从 admin.service.ts 拆出的纯函数与私有辅助（无状态）。

import * as crypto from 'crypto';
import { aesDecrypt } from '../../common/utils/crypto';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';

/** 校验 ADMIN_PASS_HASH（格式 scrypt:<saltB64>:<hashB64>），timingSafeEqual 防时序侧信道 */
export function verifyScryptHash(password: string, stored: string): boolean {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !parts[2]) return false;
  try {
    const salt = Buffer.from(parts[1], 'base64');
    const expected = Buffer.from(parts[2], 'base64');
    const actual = crypto.scryptSync(password, salt, expected.length);
    return expected.length > 0 && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export const MAX_FAILS = 5;
export const LOCK_SECONDS = 15 * 60;

// Prisma TIME 读成 1970 Date，UTC 时刻即营业时刻
export function hhmmOf(v: any): string {
  if (!v) return '';
  const s = v instanceof Date ? v.toISOString() : String(v);
  const m = s.match(/(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : '';
}

export function minutesOf(hhmm: string): number {
  const [h, m] = String(hhmm).slice(0, 5).split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export function parseHHmm(raw: string, label: string): Date {
  const s = String(raw || '').slice(0, 5);
  if (!/^\d{2}:\d{2}$/.test(s)) throw new BizError(ErrorCode.VALIDATION_ERROR, `${label}格式应为 HH:mm`);
  const [h, m] = s.split(':').map(Number);
  if (h > 23 || m > 59) throw new BizError(ErrorCode.VALIDATION_ERROR, `${label}格式应为 HH:mm`);
  return new Date(Date.UTC(1970, 0, 1, h, m, 0));
}

/** 后台展示用：解开加密手机号；解不开就当没号 */
export function decryptPhone(encrypted?: string | null): string | null {
  if (!encrypted) return null;
  try {
    return aesDecrypt(encrypted) || null;
  } catch {
    return null;
  }
}
