# 测试

## 纯逻辑单测（快，无需任何外部服务）

覆盖：支付 XML 解析/验签、北京时间工具。

```bash
cd backend
npm test
```

## e2e 测试（下单扣库存 → 支付回调入账 → 退款，真实走 HTTP + 测试库）

需要：**独立测试 MySQL**（不碰生产库）+ **独立测试 Redis**（不碰生产 redis）。

```bash
# 一次性准备：拉起测试 MySQL（端口 3309）+ 测试 Redis（端口 6382）、建表、写种子
cd backend
bash test/scripts/setup-e2e.sh

# 每次跑测试（先 source 测试环境变量，再执行）
set -a && . test/.env.test && set +a
npm run test:e2e
```

要点：
- `test/.env.test` 指向 `mysql://root:testroot@127.0.0.1:3309/okaycake_test`（测试专用库）
- 测试 Redis 在 `127.0.0.1:6382`（独立容器），session/capacity 等 key 不会污染生产 redis
- 微信回调不走真微信：测试里直接用服务方法 + 自签参数（`test/money-lifeline.e2e-spec.ts` 的 `wxCallback`）

## 新增测试放哪

- 纯函数/模块级逻辑 → `src/**/*.spec.ts`（`npm test`）
- 走 HTTP + DB 的整链 → `test/*.e2e-spec.ts`（`npm run test:e2e`）
