// npm test 的纯逻辑单测：模块顶层会读 env（AES_KEY/JWT_SECRET/PHONE_HASH_SALT）。
// 只在缺失时补测试默认值，避免覆盖真实环境。
if (!process.env.AES_KEY) process.env.AES_KEY = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'jest-unit-test-secret-0123456789abcdef';
if (!process.env.PHONE_HASH_SALT) process.env.PHONE_HASH_SALT = 'jest-unit-test-salt';
