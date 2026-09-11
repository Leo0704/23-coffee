# 23COFFEE 咖啡店系统

一个咖啡店的全栈系统：**微信小程序下单 + 管理后台 + NestJS 后端**。含微信支付、合并单（一次付多笔不同交付时间）、耗材配方扣料、紧急关单等。

## 目录结构

```
backend/        NestJS + Prisma + MySQL + Redis（业务 API + 定时任务 + 微信支付回调）
admin/          React 管理后台（Vite；收银台/订单/商品/库存）
miniprogram/    微信小程序（原生 TS，开发者工具打开 miniprogram/ 目录）
nginx/          网关 nginx 配置（nginx.conf 开发 / nginx.conf.prod 生产 HTTPS）
certs/          证书目录（fullchain.pem / privkey.pem TLS 证书；线上退款为纯人工，无微信商户证书）
docker-compose.yml  一键编排 mysql/redis/app/admin/nginx
生产部署方案.md   从零到上线的完整步骤（域名/备案/证书/微信支付申请）
功能模块深度评估报告.md 代码审查与修复进度（含待办清单）
```

## 本地启动

```bash
cp env.dev.example .env      # 本机开发模板（生产用 env.prod.example），按注释填密钥
docker compose up -d --build
```

- 后端 API：`http://127.0.0.1:3000/api/v1`（默认只绑本机；真机预览在 `.env` 设 `APP_BIND=0.0.0.0`）
- 管理后台：浏览器开 `http://localhost:8080`（登录密码见 `.env` 的 `ADMIN_PASS_HASH`）
- 小程序：微信开发者工具打开 `miniprogram/`，开发版自动连本地地址（见 `miniprogram/config.ts`）

### .env 关键项

| 变量 | 用途 |
|---|---|
| DATABASE_URL / MYSQL_* | 数据库连接 |
| REDIS_PASSWORD / REDIS_URL | Redis 密码与连接（限流/会话/队列/幂等；密码只允许字母数字） |
| JWT_SECRET / JWT_EXPIRES_IN | 登录令牌（默认 7 天） |
| AES_KEY / PHONE_HASH_SALT | 手机号加密与撞号检索盐（首配即定，勿改） |
| ADMIN_USER / ADMIN_PASS_HASH | 后台账号与密码哈希（`cd backend && node scripts/gen-admin-hash.js '密码'` 生成） |
| WX_APPID / WX_SECRET / WX_MCH_ID / WX_PAY_KEY | 微信登录与支付（退款为线下人工，无商户证书） |
| WX_NOTIFY_URL | 支付回调地址（须 https） |
| LOG_LEVEL / LOG_DIR | 结构化日志 |

## 常用命令

```bash
# 数据库结构变更后：先改 backend/prisma/schema.prisma，再生成 + 应用迁移（历史用裸 db push，已停用）
# ① 生成迁移（会临时建 shadow 库对比，需 root 权限连库）：
#    docker compose exec app sh -c 'DATABASE_URL="mysql://root:${MYSQL_ROOT_PASSWORD}@mysql:3306/${MYSQL_DATABASE}" npx prisma migrate dev --name 本次改动说明 --schema prisma/schema.prisma'
# ② 应用迁移（开发/生产部署统一入口）：
docker compose exec app npx prisma migrate deploy
# 首次建库引导（店主账号+主店），幂等可重复跑
docker compose exec app node prisma/bootstrap.js
# 资金回归测试（后端目录；需要独立测试库，见 backend/test/README.md）
cd backend && set -a && . test/.env.test && set +a && npm run test:e2e
# 看后端日志
docker compose logs -f app
# 提交前本地跑一次（与 CI 同款、零依赖、秒级）
node scripts/check-contract-drift.mjs   # 前后端错误码契约漂移
node scripts/check-miniprogram.mjs     # 小程序静态结构（组件完整性/方法引用/事件绑定/标签闭合）
```

## 生产上线

完整步骤见《生产部署方案.md》。关键点：
1. 域名解析 + ICP 备案 + 正式证书放 `certs/`
2. `.env` 用强随机密钥，`NODE_ENV=production`
3. `NGINX_CONF=nginx.conf.prod docker compose up -d --build`（HTTPS 反代，443）
4. 微信公众平台配置服务器域名（https）；支付商户号回调域名校验
