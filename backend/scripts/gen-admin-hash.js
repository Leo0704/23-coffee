/**
 * 生成 ADMIN_PASS_HASH（scrypt，格式 scrypt:<saltB64>:<hashB64>）。
 * 用法：node scripts/gen-admin-hash.js '你的后台密码'
 * 输出一行直接贴进 .env（替换掉 ADMIN_PASS 明文行后即可删除 ADMIN_PASS）。
 */
const crypto = require('crypto');
const pass = process.argv[2];
if (!pass) {
  console.error('用法: node scripts/gen-admin-hash.js <明文密码>');
  process.exit(1);
}
// 密码强度下限：管理员账号是全部资金/库存的钥匙，弱口令可被在线爆破（已有失败计数兜底，但不该依赖它）
if (pass.length < 8) {
  console.error('拒绝：密码至少 8 位（建议 12 位以上、含字母+数字+符号）。这个口令就是后台唯一的钥匙。');
  process.exit(1);
}
if (pass.length < 12 || !/\d/.test(pass) || !/[A-Za-z]/.test(pass)) {
  console.error('警告：该密码强度偏弱，建议 12 位以上且同时包含字母与数字。仍按你的输入生成。');
}
// 注意：scrypt 的盐必须传 Buffer（同 verify 侧 decode 后一致），不能传 base64 字符串，否则校验永远失败
const saltBuf = crypto.randomBytes(16);
const salt = saltBuf.toString('base64');
const hash = crypto.scryptSync(pass, saltBuf, 64).toString('base64');
console.log(`ADMIN_PASS_HASH=scrypt:${salt}:${hash}`);
