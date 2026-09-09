import * as jwt from 'jsonwebtoken';

// 登录凭证签名密钥：必须从环境变量读取强随机值，无默认值、无兜底
// 若未配置或过短，直接拒绝启动，防止攻击者用已知默认密钥伪造通行证
const SECRET = process.env.JWT_SECRET || '';
// 示例占位值一并拉黑：照抄 .env.example = 密钥公开，等同于无钥
const WEAK = new Set(['change-me', 'change-me-generate-with-openssl-rand']);
if (!SECRET || WEAK.has(SECRET) || SECRET.length < 32) {
  throw new Error('JWT_SECRET 未配置或过弱：请设置至少 32 位的强随机密钥（openssl rand -hex 32 生成），不得使用示例占位值');
}
const EXPIRES = process.env.JWT_EXPIRES_IN || '7d';

export interface JwtPayload {
  uid: number;
  openid: string;
  role: number;
  // 凭证来源：'admin' 表示管理后台签发，与小程序会话分开存放，互不顶号
  scope?: 'admin';
}

export function signToken(payload: JwtPayload): string {
  return jwt.sign(payload, SECRET, { expiresIn: EXPIRES as any });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, SECRET) as JwtPayload;
}

// 只解码不验签：供幂等中间件等非鉴权场景提取 uid（不用于权限判断）
export function decodeToken(token: string): JwtPayload | null {
  try {
    return jwt.decode(token) as JwtPayload | null;
  } catch {
    return null;
  }
}
