import * as crypto from 'crypto';
// 模块加载期也走结构化日志（不依赖 Nest 容器）
import { getLogger } from '../logger/logger';
const log = getLogger('Crypto');

// 手机号等敏感数据加密密钥：必须从环境变量读取，无默认值
// 未配置时直接拒绝启动，防止用已知默认密钥解开所有用户手机号
const rawKey = process.env.AES_KEY || '';
if (!rawKey || rawKey === 'change-me-32-hex-chars-0000000000' || rawKey.length < 16) {
  throw new Error('AES_KEY 未配置或过弱：请在 .env 设置至少 16 位的强随机密钥（如 openssl rand -hex 32 生成）');
}
const KEY = rawKey.padEnd(32, '0').slice(0, 32);

export function aesEncrypt(plain: string): string {
  if (!plain) return '';
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(KEY), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return iv.toString('hex') + ':' + enc.toString('hex');
}

export function aesDecrypt(payload: string): string {
  if (!payload) return '';
  const [ivHex, encHex] = payload.split(':');
  if (!ivHex || !encHex) return '';
  const iv = Buffer.from(ivHex, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(KEY), iv);
  const dec = Buffer.concat([decipher.update(Buffer.from(encHex, 'hex')), decipher.final()]);
  return dec.toString('utf8');
}

// 手机号哈希盐：建议在 .env 配置 PHONE_HASH_SALT 强随机串
// 未配置时保留默认值以兼容存量数据的查询，但启动时告警（默认盐可被穷举反查手机号）
const PHONE_SALT = process.env.PHONE_HASH_SALT || 'okaycake:';
if (!process.env.PHONE_HASH_SALT) {
  log.warn('PHONE_HASH_SALT 未配置，正在使用默认盐，存在手机号被穷举反查的风险；请在 .env 配置强随机盐（注意：换盐后存量 phoneHash 无法匹配，需迁移数据）');
}

export function hashPhone(phone: string): string {
  return crypto.createHash('sha256').update(`${PHONE_SALT}${phone}`).digest('hex');
}

export function maskPhone(phone: string): string {
  if (!phone || phone.length < 7) return phone;
  return phone.slice(0, 3) + '****' + phone.slice(-4);
}