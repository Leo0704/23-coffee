#!/usr/bin/env node
/**
 * 契约漂移守卫（零依赖，node 直接跑）
 *
 * 为什么要有它：后端成功码从 0 改成 200、认证码从 10004 改成 20001-20003 时，
 * 小程序跟着改了，管理后台漏改——CI 只对 admin 做类型检查 + 构建，运行时错在 CI 里抓不到，
 * 结果后台会把每个"成功"响应判成失败。本脚本把"两端必须与后端同契约"变成一条 CI 断言。
 *
 * 检查内容：
 *   1) 后端错误码枚举里认证码没有被悄悄改号（JWT_INVALID/EXPIRED/MALFORMED）
 *   2) 两个客户端（管理后台 / 小程序）都声明了成功码 200
 *   3) 两个客户端都把 20001/20002/20003 纳入认证类错误
 *   4) 两个客户端都不再使用旧契约（.code === 0 判成功、10004 当认证码）
 *
 * 用法：node scripts/check-contract-drift.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const SUCCESS = 200;
const AUTH_CODES = ['20001', '20002', '20003'];
const ENUM_CODES = [
  ['JWT_INVALID', '20001'],
  ['JWT_EXPIRED', '20002'],
  ['JWT_MALFORMED', '20003'],
];
const CLIENTS = [
  { file: 'admin/src/api/index.ts', label: '管理后台' },
  { file: 'miniprogram/services/api.ts', label: '小程序' },
];

// 去掉 // 与 /* */ 注释：警示性注释里会提到旧码（如「10004 已不是认证码」），不该误报
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

const problems = [];
const check = (label, ok, detail) => {
  if (!ok) problems.push(detail ? `${label}（${detail}）` : label);
};

// 1) 后端枚举：认证码不得改号
const enumPath = resolve(root, 'backend/src/common/enums/error-code.enum.ts');
if (!existsSync(enumPath)) {
  problems.push(`找不到错误码枚举：${enumPath}`);
} else {
  const enumSrc = readFileSync(enumPath, 'utf8');
  for (const [name, val] of ENUM_CODES) {
    check(
      `后端枚举 ${name} 应为 ${val}`,
      new RegExp(`${name}\\s*=\\s*${val}\\b`).test(enumSrc),
      '号段被改动，前后端会立刻对不上',
    );
  }
}

// 2)-4) 两个客户端必须与后端同契约
const successDecl = new RegExp(`\\b(?:const|let|var)\\s+\\w+\\s*=\\s*${SUCCESS}\\b`);
for (const c of CLIENTS) {
  const p = resolve(root, c.file);
  if (!existsSync(p)) {
    problems.push(`${c.label}契约文件缺失：${c.file}`);
    continue;
  }
  const code = stripComments(readFileSync(p, 'utf8'));
  check(`${c.label} 缺成功码声明`, successDecl.test(code), `应有形如 const OK = ${SUCCESS}`);
  for (const a of AUTH_CODES) {
    check(`${c.label} 认证码未含 ${a}`, code.includes(a));
  }
  check(`${c.label} 仍在用旧成功码 0 判成败`, !/\.code\s*[!=]==?\s*0\b/.test(code), '应改为 200');
  check(`${c.label} 仍把 10004 当认证码`, !/AUTH_FAILED\s*=\s*10004\b/.test(code), '10004 现为「资源不存在」');
}

if (problems.length) {
  console.error('❌ 前后端契约漂移：');
  for (const p of problems) console.error('   - ' + p);
  console.error(`\n权威定义见 backend/src/common/enums/error-code.enum.ts；成功码恒为 ${SUCCESS}。`);
  process.exit(1);
}

console.log(
  `✅ 契约一致：成功码 ${SUCCESS} / 认证码 ${AUTH_CODES.join(',')}（后端枚举 + 管理后台 + 小程序）`,
);
