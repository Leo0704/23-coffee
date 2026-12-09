# 23COFFEE 咖啡店系统

一个咖啡店的全栈系统：**微信小程序下单 + 管理后台 + NestJS 后端**。含微信支付、合并单（一次付多笔不同交付时间）、耗材配方扣料、紧急关单、堂食桌码扫码点单等。

## 目录结构

```
backend/        NestJS + Prisma + MySQL + Redis（业务 API + 定时任务 + 微信支付回调）
admin/          React 管理后台（Vite；收银台/订单/商品/库存）
miniprogram/    微信小程序（原生 TS，开发者工具打开 miniprogram/ 目录）
nginx/          网关 nginx 配置（nginx.conf 开发 / nginx.conf.prod 生产 HTTPS）
certs/          证书目录（fullchain.pem / privkey.pem TLS 证书；本项目不提供退款功能，无退款证书）
scripts/        运行时脚本（备份 / 证书续期 / 上线自检 / 字体子集化 / 两条零依赖 CI 守卫）
docker-compose.prod.yml  基础编排（mysql/redis/app/admin/nginx）。所有 compose 命令都要 -f 指定它
docker-compose.dev.yml   本机私有端口覆盖（不入库：3307/6380），只给本机开发用
生产部署方案.md   从零到上线的完整步骤（域名/备案/证书/微信支付申请）
```

## 本地启动

```bash
cp env.dev.example .env      # 本机开发模板（生产用 env.prod.example），按注释填密钥
docker compose -f docker-compose.prod.yml up -d --build
```

> 编排文件带明确的 `prod` 标识（与 `docker-compose.dev.yml` 对称），Compose 不再自动找默认的
> `docker-compose.yml`——**所有 `docker compose` 命令都要带 `-f docker-compose.prod.yml`**，
> 少写会报 `no configuration file provided`。网关配置由 `.env` 的 `NGINX_CONF` 决定
> （开发模板已填 `nginx.conf`、生产模板填 `nginx.conf.prod`），**缺失直接报错、不给默认值**——
> 旧 `.env` 没有这一行时，补上 `NGINX_CONF=nginx.conf` 即可（本机开发）；
> 命令行前缀 `NGINX_CONF=nginx.conf.prod` 仍可临时覆盖。

### 后端热加载开发（可选）

容器里的后端跑的是**构建那一刻的代码快照**，改完必须 `--build` 重建（1~2 分钟）。想让改代码约 1 秒生效，可以把它搬到本机：

```bash
# 1. 腾出 3000（只停后端，MySQL/Redis 继续用容器）
docker compose -f docker-compose.prod.yml -f docker-compose.dev.yml stop app
# 2. 本机跑 watch：改代码 → 自动重编译重启
cd backend && npm run start:dev
```

前提：`backend/.env` 已存在（**已被 `.gitignore` 忽略，不会入库**）。从根 `.env` 复制，只改三处：

- `DATABASE_URL` 里的 `mysql:3306` → `127.0.0.1:3307`
- `REDIS_URL` 里的 `redis:6379` → `127.0.0.1:6380`
- `LOG_DIR` → `./logs`

（3307/6380 来自 `docker-compose.dev.yml` 的端口覆盖；没有这份覆盖文件时是 3306/6379。
两个地址不能照抄 `.env` 里的 `mysql` / `redis` 主机名——那是容器内部网络的名字，宿主机解析不了。）

管理后台不用切换：`cd admin && npm run dev` 本身就是 Vite 热更新。

改完想回到容器：`Ctrl+C` 停掉 watch，再
`docker compose -f docker-compose.prod.yml -f docker-compose.dev.yml up -d app`。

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
| ADMIN_USER / ADMIN_PASS_HASH | 后台账号与密码哈希（`cd backend && node scripts/gen-admin-hash.js '密码'` 生成）。**不配则后台登不进去**：模板里这行是注释状态的，记得取消注释并填真实值 |
| WX_APPID / WX_SECRET | 微信登录（小程序 AppID 与密钥） |
| WX_MCH_ID / WX_PAY_SERIAL_NO / WX_PAY_PRIVATE_KEY / WX_PAY_API_V3_KEY / WX_PAY_PLATFORM_CERT | 微信支付 APIv3：分别用于标识商户、请求签名、回调用平台证书验签、报文 AES-GCM 解密。本项目不提供退款功能，无退款证书 |
| WX_NOTIFY_URL | 支付回调地址（须 https） |
| CORS_ORIGIN | 跨域白名单（逗号分隔）。**同时是 JSAPI 支付 `url` 的白名单**：没配时只允许 `WX_NOTIFY_URL` 所在域，小程序与同源后台本身不需要跨域 |
| WX_TPL_ORDER_PAID | 订阅消息模板 ID（支付成功）。不填则顾客只收到小程序站内通知 |
| LOG_LEVEL / LOG_DIR | 结构化日志 |

## 会员体系（v4：每杯立减 + 洗牌盲盒）

会员 = 单笔充值 ≥ 门槛（默认 100 元，后台「会员设置」可改），永久有效。权益四件事：

| 权益 | 规则 | 落点 |
|---|---|---|
| 每杯立减 | 会员每杯减 2 元；用免费杯抵掉的那一杯不再减，其余杯照减；运费不参与。大分类可单独关闭（升级后存量分类默认关闭，需在「商品管理 → 管理分类」开启） | `member_config.order_off_cents` / `categories.member_off_eligible` |
| 免费杯 | 入会送 1 杯；老带新：好友充值入会，你得 1 杯，不限次数/时间。免费杯只能抵后台在商品编辑里勾了「会员可免一杯」的商品，每杯按封顶价（默认 30 元）抵扣 | `free_cups` / `products.free_cup_eligible` |
| 老带新 | 触发点是**新会员的充值回调**，不看是否下过单；新人注册时绑定邀请人，邀请人本身必须是会员 | `membership.service.ts:unlockMembership` |
| 抽奖 | 会员每笔实付订单得 1 张抽奖券；洗牌盲盒每箱固定张数，100% 有奖；红包/免单返余额，神秘礼品到店领取；免单必须设置封顶；月预算只做对账，不再拦截中奖 | `lottery_*.ts`、`lottery_boxes` / `lottery_box_slots` |

优惠券与积分商城已彻底下线：页面、接口、下单链路、数据库表与列全部删除（迁移 `20261208010000_membership_v3_cleanup`，可幂等重跑）。

### 升级须知（每杯立减 + 洗牌盲盒）

迁移 `20261215000000_rollout_guards` 会主动收紧上线口径，部署后按下面顺序确认一次：

1. **抽奖默认关闭**：先在后台「抽奖设置」确认每箱张数（总张数 ≤ 1000）、每个免单的封顶金额，再手动开启活动。
2. **存量分类默认不参与每杯立减**：到「商品管理 → 管理分类」把要参与的大分类（如咖啡）逐个开启；甜品/蛋糕保持关闭。新建分类默认参与。
3. **没有封顶的旧免单已停用**：编辑该奖品、填写封顶金额后才能重新启用。

原因：旧奖池是权重制，转成固定配比箱后概率会变；每杯立减会放大让利；月预算硬控已取消，免单不封顶会无上限返现。

## 常用命令

```bash
# 数据库结构变更后：先改 backend/prisma/schema.prisma，再生成 + 应用迁移（历史用裸 db push，已停用）
# ① 生成迁移（会临时建 shadow 库对比，需 root 权限连库）：
#    docker compose -f docker-compose.prod.yml exec app sh -c 'DATABASE_URL="mysql://root:${MYSQL_ROOT_PASSWORD}@mysql:3306/${MYSQL_DATABASE}" npx prisma migrate dev --name 本次改动说明 --schema prisma/schema.prisma'
# ② 应用迁移（开发/生产部署统一入口）：
docker compose -f docker-compose.prod.yml exec app npx prisma migrate deploy
# 首次建库引导（店主账号+主店），幂等可重复跑
docker compose -f docker-compose.prod.yml exec app node prisma/bootstrap.js
# 资金回归测试（后端目录；需要独立测试库，见 backend/test/README.md）
# 新克隆的仓库没有 test/.env.test（在 .gitignore 里），必须先跑 setup，再加载它。
cd backend && bash test/scripts/setup-e2e.sh
cd backend && set -a && . test/.env.test && set +a && npm run test:e2e
# 看后端日志
docker compose -f docker-compose.prod.yml logs -f app
# 提交前本地跑一次（与 CI 同款、零依赖、秒级）
node scripts/check-contract-drift.mjs   # 前后端错误码契约漂移
node scripts/check-miniprogram.mjs     # 小程序静态结构（组件完整性/方法引用/事件绑定/标签闭合）
# 上线前自检（域名/备案/商户号/隐私指引这些「代码之外」的阻断项）
node scripts/preflight-check.mjs       # 本地跑校验小程序侧；在有生产 .env 的服务器上跑会额外校验支付参数
```

## 堂食桌码（扫码点单）

顾客扫桌上贴的小程序码 → 自动进堂食菜单并带上桌号 → 下单落库 → 店主在后台订单里看到「堂食 3 号桌」。

**启用步骤**（不启用则一切照旧，顾客仍可堂食下单、只是不带桌号）：

1. 后台「店铺设置」填「堂食桌数」（如 6），保存。
2. 确认服务器 `.env` 里 `WX_APPID` / `WX_SECRET` 是**真实**的小程序凭据（占位值会导致生成失败）。
3. 后台「堂食桌码」页点「生成缺失的桌码」→ 打印/右键另存 → 贴到对应桌上。

实现要点：
- 桌码由后端调微信 `getwxacodeunlimit` 生成（`check_path:false`，小程序未发布也能先打码），PNG 存 `backend/uploads/dine-codes/{shopId}_{tableNo}.png`，走 nginx `/uploads/` 静态分发。
- **`/uploads/` 必须在后台容器自己的 nginx 里也转发到后端**（见 `admin/nginx.conf`）：后台站点的兜底是 `try_files … /index.html`，不转发的话桌码/商品图会变成一堆 HTML 裂图。
- `scene` 传 `t{桌号}`（微信限制 32 字符且 `page` 不能带 query，参数只能塞 `scene`）。
- 桌号是**受校验的整数**，不是自由文本：`tableCount=0`（未启用）或超出桌数都会在下单前拒绝——避免产生店主找不到的桌单。打包/外卖单会静默忽略传入的桌号（兼容旧客户端）。
- 桌号只对堂食生效，小程序端 4 小时过期（防「今天 3 号桌、明天在家点外卖却还挂着 3 号桌」）。
- 顾客进菜单页时会拿本地缓存的桌号向后端**再确认一次**：店主撤桌/改小桌数后，旧桌号会被当场清掉，而不是等顾客填完一整单才在提交时被拒。
- 生成失败按微信 `errcode` 分开提示（凭据错 / 页面未发布 41030 / 被限流 45009），并附上微信原文，不把所有原因都写成「凭据没配」。

## 生产上线

完整步骤见《生产部署方案.md》。关键点：
1. 域名解析 + ICP 备案 + 正式证书放 `certs/`
2. `.env` 用强随机密钥，`NODE_ENV=production`
3. `NGINX_CONF=nginx.conf.prod docker compose -f docker-compose.prod.yml up -d --build`（HTTPS 反代，443）
4. 微信公众平台配置服务器域名（https）；支付商户号回调域名校验
