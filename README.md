# 23COFFEE 咖啡店系统

一个咖啡店的全栈系统：**微信小程序下单 + 管理后台 + NestJS 后端**。含会员积分/抽奖/优惠券、微信支付、余额充值、积分商城兑换、合并单（一次付多笔不同交付时间）、耗材配方扣料、每日产能配额等。

## 目录结构

```
backend/        NestJS + Prisma + MySQL + Redis（业务 API + 定时任务 + 微信支付回调）
admin/          React 管理后台（Vite；收银台/订单/商品/会员/营销/库存）
miniprogram/    微信小程序（原生 TS，开发者工具打开 miniprogram/ 目录）
nginx/          网关 nginx 配置（nginx.conf 开发 / nginx.conf.prod 生产 HTTPS）
certs/          证书目录（fullchain.pem / privkey.pem；wxpay/ 放微信退款商户证书）
docker-compose.yml  一键编排 mysql/redis/app/admin/nginx
生产部署方案.md   从零到上线的完整步骤（域名/备案/证书/微信支付申请）
功能模块深度评估报告.md 代码审查与修复进度（含待办清单）
```

## 本地启动

```bash
cp .env.example .env        # 按注释填密钥（数据库密码/JWT/AES 等）
docker compose up -d --build
```

- 后端 API：`http://127.0.0.1:3000/api/v1`（默认只绑本机；真机预览在 `.env` 设 `APP_BIND=0.0.0.0`）
- 管理后台：浏览器开 `http://localhost:8080`（登录密码见 `.env` 的 `ADMIN_PASS_HASH`）
- 小程序：微信开发者工具打开 `miniprogram/`，开发版自动连本地地址（见 `miniprogram/config.ts`）

### .env 关键项

| 变量 | 用途 |
|---|---|
| DATABASE_URL / MYSQL_* | 数据库连接 |
| REDIS_URL | Redis（限流/会话/队列/幂等） |
| JWT_SECRET / JWT_EXPIRES_IN | 登录令牌（默认 7 天） |
| AES_KEY / PHONE_HASH_SALT | 手机号加密与撞号检索盐（首配即定，勿改） |
| ADMIN_USER / ADMIN_PASS_HASH | 后台账号与密码哈希（`cd backend && node scripts/gen-admin-hash.js '密码'` 生成） |
| WX_APPID / WX_SECRET / WX_MCH_ID / WX_PAY_KEY | 微信登录与支付 |
| WX_PAY_CERT_PATH / WX_PAY_KEY_PATH | 退款商户证书（容器内路径，挂载自 certs/wxpay） |
| WX_NOTIFY_URL | 支付回调地址（须 https） |
| LOG_LEVEL / LOG_DIR | 结构化日志 |

## 常用命令

```bash
# 数据库结构变更后同步（本项目无 migrate 目录，用 push）
docker compose exec app npx prisma db push
# 首次建库引导（店主账号+主店），幂等可重复跑
docker compose exec app node prisma/bootstrap.js
# 资金回归测试（后端目录；需要独立测试库，见 backend/test/README.md）
cd backend && set -a && . test/.env.test && set +a && npm run test:e2e
# 看后端日志
docker compose logs -f app
```

## 生产上线

完整步骤见《生产部署方案.md》。关键点：
1. 域名解析 + ICP 备案 + 正式证书放 `certs/`
2. `.env` 用强随机密钥，`NODE_ENV=production`
3. `NGINX_CONF=nginx.conf.prod docker compose up -d --build`（HTTPS 反代，443）
4. 微信公众平台配置服务器域名（https）；支付商户号回调域名校验
