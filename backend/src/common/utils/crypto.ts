import * as crypto from 'crypto';
// 模块加载期也走结构化日志（不依赖 Nest 容器）
import { getLogger } from '../logger/logger';
const log = getLogger('Crypto');

// 手机号等敏感数据加密密钥：必须从环境变量读取，无默认值
// 未配置时直接拒绝启动，防止用已知默认密钥解开所有用户手机号
const rawKey = process.env.AES_KEY || '';
// 示例占位值一并拉黑；长度提到 ≥32 hex（AES-256）
const WEAK = new Set(['change-me-32-hex-chars-0000000000']);
if (!rawKey || WEAK.has(rawKey) || rawKey.length < 32) {
  throw new Error('AES_KEY 未配置或过弱：请设置 32 位 hex 强随机密钥（openssl rand -hex 16 输出 32 字符），不得使用示例占位值');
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

// 手机号哈希盐：必须在 .env 配置 PHONE_HASH_SALT 强随机串（system 未上线，无需兼容旧盐）
// 生产环境缺失直接拒启——默认盐是公开常量，配合公开尾号可被离线穷举反查手机号
const PHONE_SALT = process.env.PHONE_HASH_SALT || 'okaycake:';
if (!process.env.PHONE_HASH_SALT) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('PHONE_HASH_SALT 未配置：生产环境拒绝启动。请用 `openssl rand -base64 24` 生成后写入 .env（注意：上线后换盐会失效存量 phoneHash，首次部署就配好）');
  }
  log.warn('PHONE_HASH_SALT 未配置，正在使用默认盐（仅限开发环境）；生产会拒绝启动');
}

export function hashPhone(phone: string): string {
  return crypto.createHash('sha256').update(`${PHONE_SALT}${phone}`).digest('hex');
}

export function maskPhone(phone: string): string {
  if (!phone || phone.length < 7) return phone;
  return phone.slice(0, 3) + '****' + phone.slice(-4);
}