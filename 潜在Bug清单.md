# 潜在 Bug 清单

> **审查日期**：2026-09-22
> **代码版本**：`main @ 6d86f49`（工作区干净）
> **审查方式**：分四块并行细读 —— 后端资金链路（order/payment/stock）、后端会员资产（membership/券/余额/积分/抽奖）、后端公共设施与鉴权（common/auth）、两个前端（小程序 + 管理后台）。
> **本文档只记录问题，未修改任何一行代码。**

---

## 怎么读这份文档

**严重度**

| 级别 | 含义 |
|---|---|
| **P0** | 直接造成资金或顾客资产损失（钱、券、余额、积分） |
| **P1** | 系统可用性或安全性问题（停摆、被绕过、信息泄露） |
| **P2** | 体验、可维护性、特定条件下才会出问题 |

**复核状态**

| 标记 | 含义 |
|---|---|
| ✅ **已复核** | 主审已读对应代码并确认逻辑成立；标「实测」的另外跑了可执行实验验证 |
| ⚠️ **待验证** | 逻辑成立，但需要并发、真机或特定运行环境才能坐实；或来自分块审查、主审未逐条复核 |

---

## 摘要

| 编号 | 级别 | 一句话 | 复核 |
|---|---|---|---|
| P0-1 | P0 | 满额券「终身封顶」，且档位照常推进 → 该档永久作废 | ✅ 已复核 |
| P0-2 | P0 | 生日券一辈子只发得出来一次（要等一年才暴露） | ✅ 已复核 |
| P0-3 | P0 | 组合单被微信重复通知时，误报「请线下退款给顾客」 | ✅ 已复核 |
| P0-4 | P0 | 积分 / 抽奖次数在并发下双发 | ✅ 已复核 |
| P0-5 | P0 | 组合单退款登记漏拦「余额支付单」→ 台账虚增 | ✅ 已复核 |
| P0-6 | P0 | 混合单用满减券 100% 失败，报错还指错原因 | ✅ 已复核 |
| P0-7 | P0 | 收银台幂等键在失败时被换掉 → 重试重复建单 | ✅ 已复核 |
| P0-8 | P0 | 小程序下单未带幂等键 → 超时重试重复下单 | ✅ 已复核 |
| P1-1 | P1 | Redis 抖动会让后端进程直接退出（全店停摆） | ✅ 已复核 + 实测 |
| P1-2 | P1 | 北京时间「当日结束」少算一整天 | ✅ 已复核 + 实测 |
| P1-3 | P1 | 限流可被 URL 加个参数整条绕过 | ✅ 已复核 |
| P1-4 | P1 | Redis 抖动 → 全体在线用户被强制登出 | ✅ 已复核 |
| P1-5 | P1 | 内部错误原文（含数据库地址）回给客户端 | ✅ 已复核 |
| P1-6 | P1 | 微信外呼没有超时设置 | ✅ 已复核 |
| P1-7 | P1 | 并发下第二笔真实到账被静默吞掉 | ⚠️ 待验证（需并发） |
| P1-8 | P1 | 组合单子单激活异常被吞 → 子单永久卡「待付款」 | ⚠️ 待验证（需并发） |
| P1-9 | P1 | 幂等缓存 key 不含 method/path/body | ⚠️ 待验证（潜在缺陷） |
| P2-1 | P2 | 打烊自动完成 / 手工改状态是无条件写，可覆盖「已退款」 | ⚠️ 待验证（需并发） |
| P2-2 | P2 | 订阅消息授权必然弹不出来 | ⚠️ 待验证（需真机） |
| P2-3 | P2 | 订单详情缺「优惠」行，明细相加 ≠ 实付 | ✅ 已复核 |
| P2-4 | P2 | 混合单确认页金额与实付口径不一致 + 死接口 | ⚠️ 待验证 |
| P2-5 | P2 | 后台大量静默吞错，把「请求失败」显示成「没有订单」 | ✅ 已复核 |
| P2-6 | P2 | 商品兑换券（type=6）全链路无法消费 | ⚠️ 待验证 |
| P2-7 | P2 | 老带新奖励「先置 done 再发券」，发券失败不回退 | ⚠️ 待验证 |
| P2-8 | P2 | 券模板 `expiresAt` 对全部自动发券路径无效 | ⚠️ 待验证 |
| P2-9 | P2 | 退款扣回积分非原子 + 存在「买→兑→退」套利 | ⚠️ 待验证 |
| P2-10 | P2 | 后台手动调余额是 check-then-act | ⚠️ 待验证 |
| P2-11 | P2 | DTO 校验失败时响应 `message` 是数组，违反响应契约 | ⚠️ 待验证 |
| P2-12 | P2 | 前端若干竞态与状态问题（7 项） | ⚠️ 待验证 |

---

# P0：资金与顾客资产

## P0-1 满额券「终身封顶」，且档位照常推进

**位置**
- 限领闸门：`backend/src/modules/membership/membership.service.ts:480-488`
- 档位推进：`backend/src/modules/membership/membership.service.ts:627-635`（常青模式；活动窗模式 `:651-659` 同型）

**代码**

```ts
// :480-488 限领闸门：注意 status: { not: 4 } —— 已用(status=2)、已过期(仍是 status=1) 全算「持有」
const held = await tx.userCoupon.count({ where: { userId, couponId: coupon.id, status: { not: 4 } } });
if (held >= coupon.perUserLimit) { ...; return { created: false }; }

// :627-635 档位推进：grantReward 的返回值被丢弃
for (let i = 0; i < toGrant; i++) {
  await this.grantReward(tx, { source: 'milestone', userId, orderId,
    eventKey: `ms:${userId}:l:${lvl}`, couponId: rule.couponId!, ... });   // ← 返回值没人看
}
await tx.user.update({ where: { id: userId }, data: { couponMilestoneLevel: level + toGrant } });
```

**为什么错（两个独立缺陷叠加）**

1. `perUserLimit` 的口径把「已用」「已过期」都算作持有 → 等效于**终身封顶** = `perUserLimit`。生产配置 `满额3元券 .. per_user_limit = 2`（见 `backend/prisma/migrations/20260910000000_membership_base/migration.sql:224-226`）。
2. `grantReward` 因限领或总量耗尽返回 `created: false` 时，`couponMilestoneLevel` **照常推进**；而 `eventKey = ms:{uid}:l:{lvl}` 这个档位此后再也不会被发放 → **该档永久作废，且没有补发入口**（退款对账 `reconcileMilestoneAfterRefund` 只作废多余券，不补发）。

**触发场景**：用户累计实付达到第 3 档（满额券限领 2）起，每次满额都命中限领，只剩一行 `grant skipped: per-user limit` 的 warn 日志。

**影响**：满额玩法对每个用户实际最多发 2 张券，之后顾客花的钱全部白花；档位虚高、账实不符且不可补发。

**修复方向**
- 档位只按**真正发出的券**推进：`const res = await this.grantReward(...); if (!res.created) break;` 并按实际成功数推进 `couponMilestoneLevel`。
- `perUserLimit` 口径排除已用/已过期：改为只统计 `status: 1`（未使用且未过期）。

**验证方法**：建一张 `perUserLimit=2` 的券 + `milestone` 规则，顺序把累计实付推到第 4 档 → 断言 `userCoupons.length === 2` 而 `couponMilestoneLevel === 4`（当前实现下第 3、4 档无券）。

---

## P0-2 生日券一辈子只发得出来一次

**位置**：`backend/src/modules/membership/membership.service.ts:979-990`（发放）+ `:480-488`（闸门）

**代码**

```ts
// :979-990 —— 「一年一张」只看发放账本
const issuedThisYear = await this.countBySourceSince(u.id, 'birthday', yearStart);
if (issuedThisYear > 0) continue;
const res = await this.prisma.$transaction((tx) =>
  this.grantReward(tx, { source: 'birthday', userId: u.id,
    eventKey: `birthday:${u.id}:${year}`, couponId: tpl.id, validFrom, validTo, ... }),
);
if (!res.created) continue;
```

**为什么错**：`grantReward` 内部的限领闸门（`:480-488`）用的是 `status: { not: 4 }`。而**全项目没有任何地方把过期券改成失效状态**：

```
$ grep -rn "status: 3" backend/src/        # 无任何结果
$ grep -rn "userCoupon.update" -A4 backend/src/ | grep -oE "status: [0-9]+" | sort | uniq -c
      9 status: 1
      7 status: 2
      2 status: 4
```

也就是说过期券永远停在 `status = 1`。生产配置 `生日88折券 .. valid_days = 7, per_user_limit = 1`。第一年那张过期后仍被算作「持有」，第二年 `held = 1 >= perUserLimit = 1` → `res.created = false` → `continue`。「一年一张」的账本闸门在限领闸门**之下**，根本走不到。

**触发场景**：任何用户过第二个生日（第一年那张无论用过、没用过、过期没过期，都一样）。

**影响**：`listGameplay` 仍在宣传「生日前 3 天自动发生日券（一年一张）」，实际**一生只发一次**。这是要等一年才暴露、最隐蔽的一类权益丢失。

**修复方向**：同 P0-1（限领口径排除已用/已过期）；另建议加一个「把已过期券置为失效」的收尾任务，否则这个口径问题会在多处复现。

**验证方法**：脚本造一张 `perUserLimit=1` 的券 + 一条 `status=1, validTo=昨天` 的 `userCoupon`，再调 `issueBirthdayCoupons()` → 返回 `created: false`。

---

## P0-3 组合单被微信重复通知时，误报「请线下退款给顾客」

**位置**：`backend/src/modules/payment/payment.service.ts:186-192`（组单）
对照：`backend/src/modules/payment/payment.service.ts:119`（单单，有正确短路）
落点：`backend/src/modules/payment/payment.service.ts:539` → `remindManualRefund('group', ...)`

**代码**

```ts
// 单单路径 :119 —— 同笔已处理（含已退）直接回成功，正确
if (order.payTradeNo === tradeNo) return this.v3Ok();

// 组单路径 :186-192 —— 没有对应的「同笔」短路
const orders = await svc.order.findMany({ where: { groupId: g.id, status: 1 } });
const canCredit = orders.length > 0 && creditSum === Number(g.finalAmount) && g.status === 1;
if (!canCredit) {
  await this.journalCancelledGroupPaid(svc, g, tradeNo);   // → remindManualRefund('group', ...)
  return { ok: true, message: 'OK' };
}
```

**为什么错**：`canCredit` 把两种完全不同的情况合并成一个布尔：
- (a) 组被取消 / 子单漂移 —— 钱不该收 → 该提醒；
- (b) **组已付款成功，本次只是同一笔通知的重投** —— 钱本来就该收 → **不该提醒**。

首次回调成功时组被置为 `status = 2`，子单全部置为 `status = 2`；**重投进来时 `findMany({ status: 1 })` 为空** → `canCredit = false` → 走到 `journalCancelledGroupPaid`。其中 `if (!g.payTradeNo)` 会跳过状态改写（组已付款，不应被改），但**后面的 `remindManualRefund` 无条件执行**。

**触发场景**：微信支付结果通知会重复投递（官方明确要求商户按幂等实现），应答慢或丢失更会触发重推。本函数「先抢组状态、再逐子单写库 + 入队 + 跑会员结算」，一轮偏慢时重投几乎必然。

**影响**：店主收到「组合单 G…：组合单已取消仍收到付款 ¥xx，请线下退给顾客并在后台『退款登记』入账」的告警 + 站内信。**按提示操作就是真金白银损失**（把已经收到的钱退给顾客），同时台账多记一笔退款、订单被置取消。这是本清单里唯一能直接让店主主动退错钱的路径。

**修复方向**：在 `canCredit` 判定之前补一道同笔短路，与单单路径对齐：

```ts
if (g.payTradeNo === tradeNo) return { ok: true, message: 'OK' };
```

**验证方法**：复用 `backend/test/money-lifeline.e2e-spec.ts:662` 的组支付用例，把 `payOk(wxV3Txn({ out_trade_no: g.groupNo, total: g.finalAmount }))` 用**同一 payload（同 transaction_id）连打两次**，断言 `orderStatusLog.count({ note: 'manual-refund-remind' }) === 0` 且组仍为 `status = 2`。当前会造出 1 条假提醒。

---

## P0-4 积分 / 抽奖次数在并发下双发

**位置**
- 积分：`backend/src/modules/membership/membership.service.ts:533-544`
- 抽奖次数：`backend/src/modules/membership/membership.service.ts:560-572`
- 对照（写对了的券分支）：`backend/src/modules/membership/membership.service.ts:502-514`

**代码**

```ts
// :502-514 券分支 —— 正确：冲突时收口返回
const logRow = await this.insertIdempotent<{ id: number } | null>(
  async () => (await tx.grantLog.create({ data: { ... rewardType: 1, ... } })) as { id: number },
  () => null,
);
if (!logRow) return { created: false };        // ← 关键收口

// :533-544 积分分支 —— 返回值被丢弃，照样加积分
await this.insertIdempotent(
  () => tx.grantLog.create({ data: { ... rewardType: 2, pointsAmount: opts.pointsAmount, ... } }),
  (): any => ({ created: false }),             // ← 冲突的返回值没人看
);
await tx.user.update({ where: { id: userId }, data: { points: { increment: opts.pointsAmount } } });

// :560-572 次数分支 —— 同型，且冲突了还报 created: true
await this.insertIdempotent(() => tx.grantLog.create({ ... }), (): any => ({ created: false }));
await tx.user.update({ where: { id: userId }, data: { lotteryChances: { increment: opts.chancesAmount } } });
return { created: true };
```

`insertIdempotent` 的定义（`:45-53`）只捕获 P2002 并返回 fallback —— MySQL 的 1062 只回滚**该条语句**，不会终止事务，所以吞掉异常后事务继续提交「加积分 + 写 pointLog」。

**触发场景**：靠账本 `eventKey` 做闸门的入口 —— `auth.service.ts:85` **每次登录**都调 `onRegister`（`membership.service.ts:168-207`）。首次登录时并发双击 / 双端 / 小程序 `onLaunch + onShow` 同时触发，即 N 个并发登录 → 1 条 `grantLog`，但积分/次数被加 N 次。注册送抽奖次数（`:1307-1320`）连订单标志位都没有。

**影响**：注册礼（种子默认 50 积分）与注册抽奖次数成倍多发，次数还能继续抽券/积分。

**次生问题**：券分支在 `remaining` 扣减（`:490-499`）**之后**才撞 `eventKey`，冲突时那张限量券配额已经扣掉且不回滚 → 限量券凭空少一张。

**修复方向**：与券分支对齐 —— 接住 `insertIdempotent` 的返回值，冲突时直接返回、不做后续写；把 `remaining` 扣减改到幂等插入之后。

**验证方法**：`Promise.all` 并发 10 次调 `/api/v1/auth/login`（或直接并发 `svc.onRegister(uid)`），断言 `grantLog` 1 条、`pointLog` 1 条、`points === 50`。现有 `membership-lifeline.e2e-spec.ts:96` 只覆盖了顺序幂等。

---

## P0-5 组合单退款登记漏拦「余额支付单」

**位置**
- 单单（有拦截）：`backend/src/modules/admin/admin-stats.service.ts:462`
- 组单（缺拦截）：`backend/src/modules/admin/admin-stats.service.ts:525-533`

**代码**

```ts
// 单单 :460-466 —— 有这道拦截
// 余额支付单不在这里登记：钱没进过店里的现金（只在余额里转了一圈），登记会虚增退款台账。
// 请走「撤销余额单」（余额秒退回卡包）。
if (order.payMethod === 2) throw new BizError(ErrorCode.VALIDATION_ERROR, '余额支付单请用「撤销余额单并退款」…');

// 组单 :527-533 —— 只有金额与状态校验，没有 payMethod 校验
const paid = g.paidAmount ?? g.finalAmount ?? 0;
if (paid <= 0) throw ...;
if (![2, 10].includes(g.status)) throw ...;
if (amount !== paid) throw ...;
const dup = await this.prisma.manualRefund.findFirst({ where: { groupId: g.id } });
if (dup) throw ...;
```

**为什么错**：`payGroupWithBalance` 会写 `orderGroup.payMethod = 2`，但组单登记退款不看它 → 把余额支付的组合单当**现金退款**登记：钱从余额扣走了却不退回余额，`manualRefund` 台账多一笔现金支出。这正是单单那条注释要拦的「虚增台账」。

**反向也有缺口**：没有「整组撤销余额单」入口；`voidBalanceOrder`（`admin-ops.service.ts:363-370`）只按子单校验 `payMethod === 2 && status === 2`，可以对组内**单张子单**单独撤销并把组留在 `status = 2`，组/子单账目从此不一致。

**触发场景**：顾客用余额付一张混合单（≥2 个交付时段），店主在退款登记界面按「组」登记。

**影响**：顾客余额凭空少一笔、门店现金台账虚增，且没有正确的整组退回路径。

**修复方向**：组单登记补 `if (g.payMethod === 2) throw ...`，并补一个按组撤销余额单的入口。

**验证方法**：复用 `backend/test/coupon-balance-lifeline.e2e-spec.ts:289` 的余额组单用例，随后带管理员 token 调 `POST /api/v1/admin/refunds { refType: 'group', refId: groupId, amount: 整组 }` → 当前返回成功且用户 `balance` 不变。

---

## P0-6 混合单用满减券 100% 失败，报错还指错原因

**位置**
- 传参处：`backend/src/modules/order/order-create.service.ts:458`
- 报错处：`backend/src/modules/membership/membership.service.ts:1349`

**代码**

```ts
// order-create.service.ts:454-458 —— 注释写着「门槛传 0：只看券本身能不能用」
await this.membership.quoteUserCoupon(userId, Number(dto.couponId), 0, 0);

// membership.service.ts:1348-1350 —— 而 type=1 的检查就是拿门槛与 goodsCents 比大小
if (c.type === 1) {
  if ((c.thresholdCents || 0) > goodsCents) throw new BizError(ErrorCode.VALIDATION_ERROR, '未满该券使用门槛');
  discount = c.discountCents || 0;
}
```

**为什么错**：`goodsCents` 传 0，任何 `thresholdCents > 0` 的满减券都会命中 `5000 > 0` 直接抛错。真正的组级优惠随后由 `groupCouponDiscount` 按整组商品额重算，这个「预检」纯属误用契约。单单路径（`order-create.service.ts:230`）传的是真实 `totalAmount`，两套口径分叉。

**触发场景**：混合单（`needSplit`）下选一张满减券。前端 `miniprogram/pages/order/preview.ts:275` 明确把非 type=6 的券留给混合单，本地门槛校验用整单合计（能选中）→ 提交才报错。

**影响**：满减券在混合单上完全不可用，且报错信息（「未满该券使用门槛」）会误导店主以为券配错了。

**修复方向**：预检改传整组商品总额；或 `quoteUserCoupon` 增加「只校验券本身」的模式参数，不要靠传 0 来复用。

**验证方法**：把 `backend/test/coupon-balance-lifeline.e2e-spec.ts` 混合单用例的券换成 `{ type: 1, thresholdCents: 5000 }`、商品合计做到 > 50 元，`POST /api/v1/orders/group` → 当前仍 400。现有用例只用无门槛券（`grantCoupon` 默认 type=2），所以漏网。

---

## P0-7 收银台幂等键在失败时被换掉 → 重试重复建单

**位置**：`admin/src/pages/Cashier.tsx:241-246`

**代码**

```tsx
} catch (e: any) {
  flash(e?.message || '下单失败');
} finally {
  submitIdem.rotate();      // ← 成功也转、失败也转
  setBusy(false);
}
```

**为什么错**：后端幂等中间件只在**成功**时缓存响应（`backend/src/common/middleware/idempotency.middleware.ts:69-76`：`statusCode === 200` 才缓存 300 秒；失败响应不缓存、释放锁让客户端重试）。所以**失败时必须保留原 key 才能防重**，而这里把 key 换成了新的。

**触发场景**：店主点「确认收款」→ 请求已到后端并建单成功（扣库存、置为已付款），但响应在回程丢了（超时 / 网关 502）→ 前端弹「下单失败」→ 店主再点一次。新 key 让后端认为是另一笔提交 → 又建一单。挂单（`holdOrder`，`:262`）同型。

**影响**：同一杯咖啡生成两张已付款现金单，**库存扣两次、营业额双计**，对账时现金与系统对不上。

**修复方向**：只在成功分支 `rotate()`；失败保留 key（失败响应不缓存，同 key 重试是安全的）。

**验证方法**：把 `/api/v1/admin/orders/cash` 的响应人为延迟到超时，连点两次，比较两次请求的 `Idempotency-Key` 是否不同、后台是否出现两张同金额订单。

---

## P0-8 小程序下单未带幂等键 → 超时重试重复下单

**位置**：`miniprogram/pages/order/preview.ts:445`、`:463`

**代码**

```ts
const group: any = await api.createOrderGroup(this.buildPayload());   // :445 没有第三个参数
const order: any = await api.createOrder(this.buildPayload());        // :463 同上
```

而接口是支持的：`miniprogram/services/api.ts:191-192`

```ts
createOrder: (data, idemKey?) => request({ url: '/orders', method: 'POST', data, idemKey, ... })
```

同一项目的支付流程传了：`miniprogram/pages/order/detail.ts:85`。**同一套能力，一处用一处没用。**

**为什么错**：`api.ts:89-91` 只有传了 `idemKey` 才加 `Idempotency-Key` 头。后端只有这个中间件能防重，没有「同一用户同一批商品 N 秒去重」的逻辑。

**触发场景**：写操作默认只试 1 次不会自动重试。响应在回程丢失（30 秒超时 / 断网）→ `catch` 里 `createdOrderId` 仍是 0（它只在收到响应后才赋值，`preview.ts:440-441`）→ 走到 `setData({ submitting: false })` 解锁 → 顾客再点一次。

**影响**：产生**两张真实订单**（两个不同 `orderNo`，各自扣一次库存、各自都能付款）。顾客订单列表出现两张待付款，可能付两次钱或留一张废单占库存；店主需要人工取消。

**修复方向**：`preview.ts:445/463` 各加一个 `newIdemKey()`（`utils/idempotency.ts` 已有该工具），成本两行。

**验证方法**：抓包 / 后端日志看 `POST /api/v1/orders` 是否带 `Idempotency-Key`；把 `api.ts` 的 `PAY_TIMEOUT_MS` 临时改成 1ms 复现「建单成功但前端报失败」，再点一次，看订单列表是否变两张。

---

# P1：可用性与安全

## P1-1 Redis 抖动会让后端进程直接退出

**位置**：`backend/src/common/middleware/idempotency.middleware.ts:70-76`（另 `:63`、`:75` 同型）

**代码**

```ts
res.json = (body: any) => {
  if (res.statusCode === 200) {
    this.redis.set(cacheKey, JSON.stringify(body), 300).finally(() => {
      this.redis.raw.del(lockKey);
    });
  } else {
    this.redis.raw.del(lockKey);       // 同样没人接这个 Promise
  }
  return originalJson(body);
};
```

**为什么错**：`redis.set(...).finally(...)` 产生的是一条**没人 await、没有 .catch** 的派生 Promise；`redis.raw.del(...)` 同理。而 `RedisService.set`（`redis.service.ts:27-33`）直接 `await this.client.set(...)`，**没有 try/catch**；ioredis 在 `maxRetriesPerRequest: 3`（`redis.service.ts:10`）下连不上/超时会 **reject** 命令 → 无人处理的 rejection → Node 默认行为是抛未捕获异常 → **进程退出**。全仓库没有任何 `process.on('unhandledRejection')` 兜底。

**实测（主审执行）**

```bash
$ node -e "Promise.reject(new Error('模拟 Redis 报错')).finally(() => {});
            setTimeout(() => console.log('进程还活着'), 300);"
# 输出：未捕获异常堆栈 + Node.js v26.7.0 退出；「进程还活着」不会打印
```

**触发场景**：小程序下单/支付/新增地址（`miniprogram/services/api.ts:191-198`、`address.ts:288`）都会带 `Idempotency-Key`。此时 Redis 重启、AOF 重放、网络抖动导致命令 reject，第一个这样的请求就会把进程带走。

**影响**：不是这一个请求 500，而是**整个进程退出**：在跑的支付回调、健康检查、所有请求全部中断；Docker `restart: unless-stopped` 下若 Redis 未恢复会反复崩。而且**客户端已经先收到 200**（响应已发出，缓存写失败发生在其后），故障完全静默。属于「可降级的依赖故障 → 全站不可用」。

**修复方向**：`.catch()` 兜住（或 `void this.redis.set(...).catch(() => {})`）；并给进程加 `unhandledRejection` 日志兜底。

**验证方法**：对 `POST /api/v1/orders`（带 `Idempotency-Key`）发请求的同时 `docker compose restart redis`，观察 app 容器日志是否出现未捕获 rejection 并重启。

---

## P1-2 北京时间「当日结束」少算一整天

**位置**：`backend/src/common/utils/beijing-time.ts:57-59`

**代码**

```ts
export function beijingDateOnlyToUtc(dateStr: string, endOfDay = false): Date {
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // Asia/Shanghai 固定 UTC+8：北京 00:00 = UTC 前一天 16:00
  return endOfDay
    ? new Date(Date.UTC(y, mo - 1, d - 1, 15, 59, 59, 999))   // ← 多了 d - 1
    : new Date(Date.UTC(y, mo - 1, d, -8, 0, 0, 0));
}
```

**为什么错**：北京 D 日 23:59:59.999 = UTC **D** 15:59:59.999，应为 `Date.UTC(y, mo - 1, d, 15, 59, 59, 999)`。写成 `d - 1` 后返回的是**前一天**的结束时刻。同一函数的 `endOfDay = false` 分支（`:59`）是对的，两个口径自相矛盾。

**实测（主审执行）**

```
输入 2024-06-15 的当日结束 → 2024-06-14T15:59:59.999Z
换算成北京时间             → 2024-06-14 23:59:59   ← 应为 2024-06-15 23:59:59
```

**触发场景与影响**（消费方为 `backend/src/modules/membership/membership.admin.service.ts:72`，用于发券/送积分规则的 `endAt`）：

- 店主配活动「6/1 ～ 6/30」→ 实际窗口 6/1 00:00 ～ **6/29 23:59:59**，**最后一天整日不发券/不送积分**（`membership.service.ts:426` 的 `if (win.endAt && t > win.endAt) return false`）；顾客最后一天消费白跑。
- 起止填同一天（单日活动）：`startAt`(6/15 00:00) > `endAt`(6/14 23:59) → 直接抛「开始日期不能晚于结束日期」（`membership.admin.service.ts:74`），**活动无法保存**。
- 编辑回显：`beijingYmdOfUtc(r.endAt)`（`:33`）把 6/15 显示成 6/14，店主每次打开表单日期都莫名少一天。

**注意**：现有 `beijing-time.spec.ts` **完全没覆盖 `beijingDateOnlyToUtc`**（只测了 ymd / monthRange），所以这个问题一直没被拦住。

**修复方向**：删除 `d - 1` 改为 `d`；并补测试覆盖 `beijingDateOnlyToUtc` 的两种模式。

---

## P1-3 限流可被 URL 加个参数整条绕过

**位置**：`backend/src/common/middleware/rate-limit.middleware.ts:18-23`

**代码**

```ts
const url = req.originalUrl || req.url || '';                        // originalUrl 含 ?query
if (url.includes('internal/payment/wx-callback')) return next();     // 直接放行，连计数都不做
const ip = req.ip || req.socket?.remoteAddress || 'unknown';
const minute = Math.floor(Date.now() / 1000 / WINDOW_SECONDS);
const sensitive = SENSITIVE_PATTERNS.some((p) => url.includes(p));   // 同样用含 query 的串
```

**为什么错**：豁免判定用的是 `originalUrl.includes(...)`，而 `originalUrl` **包含查询串**。任何 POST 只要在 URL 上挂 `?x=internal/payment/wx-callback`，就在敏感判定之前 `return next()` → **通用池（60/min）与敏感池（10/min）同时失效**。

**触发场景**：`POST /api/v1/admin/auth/login?x=internal/payment/wx-callback`（后台密码爆破）、`/api/v1/auth/dev-login?...`，以及任何 POST 的高频刷接口。

**影响**：全局限流等于摆设。**部分被兜住**：后台登录自身还有 `admin:fail:{ip}:{user}` 连续 5 次锁 15 分钟（`admin-stats.service.ts:41-52`），所以后台爆破从「10 次/分钟」退化到「5 次/15 分钟每 IP」，是防线削弱而非直接破防；真正完全没有频次保护的是 `wx-login`（每次调用都会打微信 `jscode2session` 并写库/建号）和其它公开/已登录 POST。IP 维度本身没问题（nginx 用 `$proxy_add_x_forwarded_for`）。

**修复方向**：用 `req.path`（不含 query）匹配，或改前缀精确比较。

---

## P1-4 Redis 抖动 → 全体在线用户被强制登出

**位置**：`backend/src/common/guards/jwt-auth.guard.ts:24-35`

**代码**

```ts
try {
  const payload = verifyToken(token);
  const sessionKey = payload.scope === 'admin' ? `session:admin:${payload.uid}` : `session:${payload.uid}`;
  const session = await this.redis.get(sessionKey);      // Redis 挂了 → 命令 reject
  if (!session || session !== token) throw new BizError(ErrorCode.JWT_INVALID);
  ...
} catch {                                                 // ← 连基础设施故障一起吞
  throw new BizError(ErrorCode.JWT_INVALID);
}
```

**为什么错**：`catch` 无差别兜住，既吞掉 `jsonwebtoken` 的合法校验失败，也吞掉 `redis.get` 的 rejection 与任何代码 bug，统一变成 20001 / 401，且不留一条能看出真因的日志（`all-exceptions.filter.ts:59` 打出的只是「-> 20001 JWT 令牌无效」）。

**触发场景**：Redis 慢/抖动（`maxRetriesPerRequest: 3` 下命令超时即 reject）。

**影响**：一次 Redis 抖动 → **全体在线用户同时 401**；小程序 `services/api.ts:98-118` 对 401 的处理是弹「请重新登录」+ `app.logout()`（`app.ts:67-72` 会真删本地 token，不可自愈），下单/支付中途状态丢失。排障时日志里只有一堆 401，看不到真正原因是 Redis。**会话校验失败（应 401）与基础设施故障（应 503）必须区分。**

**修复方向**：只把 `verifyToken` 与会话不匹配转成 401；`redis.get` 抛错时向上抛成 503 类错误并记录 error 日志。

---

## P1-5 内部错误原文（含数据库地址）回给客户端

**位置**：`backend/src/common/filters/all-exceptions.filter.ts:44-50`

**代码**

```ts
} else {
  // ❌ 未知异常（原生 Error 等）
  response = {
    code: 10007, // INTERNAL_SERVER_ERROR
    message: exception?.message || '服务器内部错误',   // ← 原始 Error.message 直接下发
    data: null,
    traceId: '',
  };
}
```

**为什么错**：非 `BizError` / `HttpException` 的异常（Prisma 初始化错误、ioredis 的 `Reached the max retries per request limit (which is 3)`、axios 错误、`TypeError: Cannot read properties of undefined (reading 'xxx')`）会被原样返回给客户端。注意 `PrismaClientKnownRequestError` 因带 `code` + `meta` 会走 `:39` 分支返回「数据库异常」，但 **`PrismaClientInitializationError`（连不上库）没有 `meta`** → 走这条分支，**带出容器内主机名 / 端口**（如 `Can't reach database server at mysql:3306`）。

**影响**：泄露内网拓扑与代码内部结构（信息泄露，非直接提权），并给攻击者提供探测失败原因的反馈回路。对比 `health.controller.ts` 已刻意做到「详情只进日志」，这里漏了。

**修复方向**：非业务异常统一返回固定文案，原文只进日志。

---

## P1-6 微信外呼没有超时设置

**位置**：`backend/src/common/utils/wx.ts:8`、`:22`、`:36`、`:58`

**代码**（四处同型）

```ts
const { data } = await axios.get(url);        // jscode2session / access_token
const { data } = await axios.post(...);       // subscribe/send、getuserphonenumber
```

**为什么错**：axios 默认 `timeout: 0`（永不超时）。同项目 `alert.ts:26` 的同类外呼都显式设了 3 秒，这里漏了；也没有重试/熔断。

**触发场景**：`api.weixin.qq.com` 侧变慢或网络丢包（TCP 黑洞、无 RST）时：

1. 用户登录（`POST /api/v1/auth/wx-login`，`@Public`，配合 P1-3 限流可绕）会把请求与 socket 一直挂着，服务端不回收 → 堆积；
2. `getWxAccessToken` 的全局缓存（`:17-25`）也在这条链上，一旦卡住会连带卡住所有要发订阅消息 / 换手机号的请求；
3. notify 队列的 job 卡在 worker 里直到 BullMQ 锁过期被判 stalled 后重跑 → 同一订阅消息可能重复推送。

**影响**：可用性静默劣化（句柄/内存堆积，长尾直到 OOM 或 nginx 连接耗尽）。

**修复方向**：四处外呼统一加 `timeout`（与 `alert.ts` 对齐）。

---

## P1-7 并发下第二笔真实到账被静默吞掉 ⚠️ 待验证

**位置**：`backend/src/modules/payment/payment.service.ts:134-145`

**代码**

```ts
// 条件更新：只有状态仍为"待付款"的订单才入账；并发重复回调第二次 count=0，直接回成功（幂等）
const r = await svc.order.updateMany({
  where: { id: order.id, status: 1 },
  data: { status: 2, payTime: new Date(), payTradeNo: tradeNo, paidAmount: order.finalAmount, payMethod: 1, ... },
});
if (r.count !== 1) return this.v3Ok();
```

**为什么错**：`:115-117` 的注释写明设计意图是「新的一笔真实扣款不静默吞、也不自动退 —— 记流水 + 提醒店主」，但那是基于**预读**（`:118` 的 `if (order.status !== 1)`）的顺序场景。预读与真正的状态门闩之间隔着一次往返：两笔**不同渠道**的付款并发时两边都读到 `status = 1`，先到的翻转成功，后到的 `count !== 1` 直接 `v3Ok()` —— 不记流水、不告警、不提醒，**违反自己写的意图**。

**触发场景**：顾客在微信支付页点了确认（钱已扣，小程序侧超时/未回），随后又用余额支付 → `payWithBalance` 与微信回调并发，两边都看到 `status = 1`。

**影响**：顾客被扣两次钱，系统里只有一笔的痕迹；那笔钱在 `payment_transactions`、告警、提醒里全部不存在，店主永远不会知道（除非顾客自己来问）。方向是「多收了顾客的钱且没记账」。

**修复方向**：`count !== 1` 时重读订单，若 `payTradeNo !== tradeNo` 就走 `journalManualRefundable`（与单单的跨渠道分支对齐）。

**验证方法**：e2e 里建单后 `Promise.all([POST /orders/:id/pay-balance, postWxCallback(...)])` 多跑几轮，断言「余额扣了 + 回调 200 + 无任何流水/提醒」的组合不得出现。

---

## P1-8 组合单子单激活异常被吞 → 子单永久卡「待付款」 ⚠️ 待验证

**位置**：`backend/src/modules/payment/payment.service.ts:213-241`

**代码**（逐子单写库，异常只打日志）

```ts
for (const order of orders) {
  try { await ...updateMany(...); await ...orderStatusLog.create(...); }
  catch (e) { logger.error(...); }
}
```

**为什么错**：组已置 `status = 2`、钱已收，但子单激活是逐条独立写库、每条 `try/catch` 只打日志。任一条瞬时 DB 错失败，该子单就永远停在 1，且**没有任何自动补偿**：`job.service.ts` 的孤儿清尾要求 `orderGroup.status = 10`（`status = 2` 不匹配），只有凌晨 4 点对账发一条「组账漂移」通知。

**触发场景**：激活循环期间一次 DB 抖动 / 连接断开。

**影响**：顾客订单里那张子单显示「待付款」，而 `POST /orders/:id/pay` 对它仍可用（只校验 `status === 1`），顾客很可能**再付一次** → 真实重复收款，只能人工退。

**修复方向**：整组激活放进单个事务；或失败时记为待补偿并让定时任务自愈。

---

## P1-9 幂等缓存 key 不含 method / path / body ⚠️ 待验证（潜在缺陷）

**位置**：`backend/src/common/middleware/idempotency.middleware.ts:41`、`:45`

**代码**

```ts
const cacheKey = `idem:${ns}:${key}`;      // 没有 method、没有 path、没有 body 摘要
...
const got = await this.redis.raw.set(lockKey, '1', 'EX', 30, 'NX');   // 锁 30s
```

**为什么错**：缓存 TTL 300 秒，命中即返回**上一次同 key 请求的响应体**，且**本次业务逻辑完全不执行**。因此：

- 同一个 key 打到另一个接口 → 拿到别的接口的响应；
- 前端「重试复用同 key」但用户中途改了内容（地址/数量/商品）→ 返回旧结果，**这次修改被静默吞掉**且回 200；
- 锁 TTL 只有 30s 而缓存 300s，请求耗时超过 30s 时锁先过期 → 并发重放不再被挡（恰恰是最需要幂等的慢请求）。

**现状**：当前两端客户端都按意图轮换 key（`admin/src/utils/idempotency.ts` 一次挂载一把 key；小程序 `newIdemKey()` 也是每意图一把），所以**目前没被踩到**；任何新页面漏掉轮换、或把 key 缓存在 storage/session 里复用，就会静默丢单。

**修复方向**：`cacheKey` 加入 `method + path (+ body 摘要)`；锁 TTL 与业务超时对齐。

**验证方法**：用同一 token、同一 `Idempotency-Key` 先 `POST /api/v1/users/me/addresses`，再 `POST /api/v1/orders/{id}/cancel`，观察第二次返回的是第一个接口的 body 且订单状态未变。

---

# P2：体验与特定条件下的问题

## P2-1 打烊自动完成 / 手工改状态是无条件写 ⚠️ 待验证（需并发）

**位置**：`backend/src/modules/order/order.service.ts:296-301`（打烊自动完成）、`:254-260`（`changeStatus`）

**代码**

```ts
this.prisma.order.update({ where: { id: o.id }, data: { status: 8, completedAt: new Date() } });
```

**为什么错**：典型「预读 2 → 无条件写」（`where` 里只有 `id`，没有 `status: 2`），中间还夹着查商品的往返，窗口不小。期间店主登记退款（`admin-stats.service.ts:478-482` 把 2→10）或撤销余额单（2→10），这一句把 10 **覆写成 8**，并写下 `fromStatus=2→8` 的假日志。

**影响**：订单状态与事件账不一致（已退款却显示已完成），台账的 `refunded: !(status === 2 || 8)` 也会把它算成「未退款」，需要人工核对。金额公式本身不受影响。

**修复方向**：改成 `updateMany({ where: { id, status: 2 }, ... })` 并检查 `count`。

---

## P2-2 订阅消息授权必然弹不出来 ⚠️ 待验证（需真机）

**位置**：`miniprogram/utils/subscribe.ts:7-15`；调用点 `pages/order/preview.ts:443`、`detail.ts:84`、`result.ts:54`

**代码**

```ts
const t: any = await api.getSubscribeTemplates();      // :7 先发一次网络请求
...
wx.requestSubscribeMessage({ tmplIds, complete: () => resolve() });   // :11 此时手势上下文已丢
```

**为什么错**：微信硬性要求 `wx.requestSubscribeMessage` 必须在用户 tap 的**同步执行栈**里调用，前面不能有 `await` / 网络回调，否则报 `requestSubscribeMessage:fail can only be invoked by user TAP gesture`。失败被 `subscribe.ts:16-19` 的 `catch` 只写日志吞掉。

**影响**：订阅授权弹窗一次都不会出现，顾客永远收不到「订单已支付 / 已做好」的模板消息 —— 消息通知这条链路实际是断的，但代码层面完全静默。

**修复方向**：模板 ID 提前在 `onLoad` 预取并缓存，只在 tap 回调里同步调用 `wx.requestSubscribeMessage`。

**验证方法**：真机点下单，看实时日志是否出现 `TAP gesture` 报错。

---

## P2-3 订单详情缺「优惠」行，明细相加 ≠ 实付 ✅ 已复核

**位置**：`miniprogram/pages/order/detail.ts:34`（算好了却没人用）→ `miniprogram/pages/order/detail.wxml:33-35`

```ts
o._discountText = formatMoney(o.discountAmount);   // 全项目搜索只有这一处，wxml 从未引用
```

用了优惠券的单，或混合单拆分后的子单（后端会把券优惠分摊写进每个子单的 `discountAmount`），详情页商品小计之和 + 运费 > 合计，**用户看不到被减掉的那笔钱的去向**，会认为「多扣钱了」。对比确认页是有这一行的（`preview.wxml:76`）。

**影响**：客服 / 退款沟通成本上升；对账时店主也少一行凭据。

**修复方向**：`detail.wxml` 补一行优惠展示。

---

## P2-4 混合单确认页金额与实付口径不一致 + 死接口 ⚠️ 待验证

**位置**：`miniprogram/pages/order/preview.ts:129-134`、`:177-184`、`:275`、`:299`；`miniprogram/services/api.ts:189`

- 混合单直接跳过试算：`freightAmount: 0, discountAmount: 0, finalAmount = 商品合计`；
- 但 `preview.wxml:77` 写着「本单为组合单：暂不支持用券，运费与优惠按下单实付结算」，而 `preview.ts:275` 明确把非 type=6 的券**留给混合单**（后端确实按组级券分摊优惠）—— **文案与代码互相矛盾**；
- `api.ts:189` 的 `previewOrderGroup`（对应后端 `/orders/group/preview`，返回真实运费 + 逐子单金额 + `ok/message`）**全项目没有一处调用**，是死接口。

**影响**：外卖混合单页面显示「合计 ¥X」而实际扣款 X + 运费（比显示的多）；用券混合单页面显示 X、实付更少且没有任何优惠行，**用户在付款前无法核对金额**；起送价不足、时段不可约等错误也只能等到点「去支付」才暴露。

**修复方向**：改用已有的 `/orders/group/preview` 做试算；或至少把文案与行为对齐。

---

## P2-5 后台大量静默吞错，把「请求失败」显示成「没有订单」 ✅ 已复核

**位置**（典型）：`admin/src/pages/Orders.tsx:34` + `:109`

```tsx
}).catch(() => {});                                                    // :34
{list.length === 0 && <div className="empty-state">这一栏没有订单</div>}   // :109
```

同类：`Cashier.tsx:87-90`（失败后显示「今天没有可售商品，先去商品管理上架」）、`Users.tsx:45-50`、`Stocks.tsx:31-36`、`Refunds.tsx:24`、`Products.tsx:70-71`、`Redeem.tsx:47-50`、`ProductForm.tsx:35-36`。

**触发场景**：后端 500、门店网络抖动、代理 502（非认证错误，所以 `api/index.ts:43-50` 的跳登录不会兜住）。

**影响**：店主看到「待付款 0 单 / 今天没有可售商品」，会**真的以为没有订单**而漏做，或以为商品没上架而去重复上架；错误现场无 toast 无日志，排查时完全没线索。对比小程序端每个页都有 `loadError` 态 + 重试按钮，后台这边全丢了。

---

## P2-6 商品兑换券（type=6）全链路无法消费 ⚠️ 待验证

**位置**：`backend/src/modules/membership/membership.service.ts:1358-1359`

```ts
} else if (c.type === 6) { throw new BizError(ErrorCode.VALIDATION_ERROR, '兑换券暂请分开下单'); }
```

**为什么错**：单单的 `preview` / `create` 也走 `quoteUserCoupon`（`order-create.service.ts:230`、`:458`），所以 type=6 在任何订单上都直接抛错；全后端没有第二处消费/核销 type=6 券的代码，`coupon.scope`（可兑换范围）从建券到使用**从未被读取过**。前端反而把它当可用券展示：`miniprogram/pages/order/preview.ts:265` 只把 type=6 标记成「兑换券」，仅在混合单时过滤掉（`:274`）。

**触发场景**：按 `admin/src/pages/Recharge.tsx:173` 的官方指引，把「四寸蛋糕兑换券」配成充值档赠券 → 顾客充值后那张券点任何订单都报「兑换券暂请分开下单」。

**影响**：兑换券完全不可用（顾客资产变死券），充值送券活动无法履约；同时券模板配额 / 每人限领已被消耗。

---

## P2-7 老带新奖励「先置 done 再发券」，发券失败不回退 ⚠️ 待验证

**位置**：`backend/src/modules/membership/membership.service.ts:691-706`

```ts
const marked = await this.prisma.user.updateMany({ where: { id: buyerId, inviteRewardDone: 0 }, data: { inviteRewardDone: 1 } });
if (marked.count !== 1) return;
const res = await this.prisma.$transaction((tx) => this.grantReward(tx, { ... couponId: rule.couponId! ... }));
if (res.created && res.userCouponId) { ... }     // ← created: false 时 done 已经是 1，无人回退
```

`monthlyCap` 那条路（`:686-689`）特意「先判 cap、后置 done」并注释「奖励不再被吞」，但 `grantReward` 内部的配额闸门（`remaining` 用尽 / 邀请人 `perUserLimit` 已满）正好在这条路径上被漏掉：券没发出、`done` 却烧掉了，而且**再也没有任何补发入口**（不像 cap 满会留到下一单重试）。

**影响**：热门邀请人该得的券永久丢失。

---

## P2-8 券模板 `expiresAt` 对全部自动发券路径无效 ⚠️ 待验证

**位置**：`backend/src/modules/membership/membership.service.ts:515-519`（自动路径自己算 `validTo`）；核销侧 `:1341-1346`
对照：`backend/src/modules/membership/membership.admin.service.ts:186-188`（**手动**发券会取 `min(expiresAt, now + validDays)`）

```ts
const validTo = opts.validTo ?? new Date(now.getTime() + (coupon.validDays || 30) * 86400000);  // 不看 coupon.expiresAt
```

**为什么错**：`expiresAt` 是「券模板 / 活动截止」，只在后台手动发券和充值档位检查里被尊重；满额/拉新/生日/注册/抽奖/充值赠**六条自动路径**都用 `now + validDays` 生成有效期，且使用时（`:1341-1346`）也不校验模板 `expiresAt`。

**触发场景**：建券时填了 `expiresAt`（如 11-15 截止、`validDays = 30`）但到期后忘了停用 → 11-20 用户满 100 元仍发一张 30 天有效的券，并在过期后继续核销。

**影响**：活动预算外发券（券资产无上限泄漏）；后台「该券模板已过期」的判定与实际发放/核销行为不一致。

---

## P2-9 退款扣回积分非原子 + 存在套利 ⚠️ 待验证

**位置**：`backend/src/modules/membership/membership.service.ts:759-767`

**为什么错**：`deduct` 用事务外读到的 `user.points` 做**无条件** `decrement`，可与并发兑换竞争把 `points` 扣成负数；且已花掉的积分只扣现有余额 = 欠账豁免，存在「买 → 兑 → 退」套利。

**修复方向**：改为带条件的原子更新（`where: { points: { gte: n } }`）并检查 `count`；套利行为需要业务上确认口径。

---

## P2-10 后台手动调余额是 check-then-act ⚠️ 待验证

**位置**：`backend/src/modules/membership/membership.admin.service.ts:546-553`

**为什么错**：`adjustBalance` 先查余额再写，未走项目里已有的公共守卫原语 → 并发双负调可击穿余额下限。

---

## P2-11 DTO 校验失败时响应 `message` 是数组 ⚠️ 待验证

**位置**：`backend/src/common/filters/all-exceptions.filter.ts:31`

```ts
message: body?.message ?? exception.message,
```

Nest `ValidationPipe` 抛的 `BadRequestException` 其 `getResponse()` 是 `{ message: ['xxx must be a string', ...], error, statusCode: 400 }` → 响应变成 `{ code: 400, message: ["..."], ... }`，而 `utils/api-response.util.ts:12` 声明 `message: string`。

**影响**：小程序 `services/api.ts:118` 直接 `wx.showToast({ title: body.message || '请求失败' })`，`title` 传数组不是字符串 → 轻则 toast 不显示、重则 `showToast` 参数校验失败抛错，用户端表现为「点了没反应」；同时破坏所有按 `message: string` 写的调用方与测试。

---

## P2-12 前端若干竞态与状态问题 ⚠️ 待验证

- `miniprogram/pages/order/detail.ts:79-97`：支付成功后只 `loadData()` 一次、**不轮询**，而 `result.ts:56-64` 特意用 `pollAfterPay`。已付款但回调未到时，详情页仍显示「待付款 / 立即付款」并可再点支付（后端 `order-cancel.service.ts:48-63` 会主动查单兜住误取消，所以不会真丢单，但顾客会看到困惑报错）。
- `miniprogram/pages/order/list.ts:31-33,79-83`：切 tab / `onShow` 时若上一页的 `loadingMore` 还在飞，新请求会被直接 `return`，随后旧响应 `setData` 回来 → **tab 显示「待付款」但列表是「全部」的数据**。
- `admin/src/pages/Orders.tsx:26,35`：`setPage(1)` 与 `load()` 两个 effect 同帧触发，改 URL 时会连发两次请求，响应乱序时短暂显示上一 tab 的数据。
- `admin/src/pages/ProductForm.tsx:118-131`：新建商品是「先建商品、再存配方」，`saveProductRecipe` 失败时提示「保存失败，请重试」，但商品其实已经创建 → 再点一次会**多一个重名商品**。
- `miniprogram/pages/order/list.ts:57-64`：`excludeGroups` 把已出现的 `groupId` 一路累积进 URL，长列表下 URL 会越来越长（仅隐患，未验证触发上限）。
- `miniprogram/pages/member/member.ts:244-257`：充值页的「防连点锁」设在网络请求**之后**（`if (busy) return` → `await getMe()` → `setData({ busy: true })`），网络稍慢时连点两下会建两笔充值单。对比 `preview.ts:429-439` 是先上锁再 await，写法是对的。
- `admin/src/pages/Users.tsx:105-152`：给会员充值 / 扣减余额没有任何幂等保护（`admin/src/api/index.ts:138-139` 不支持 `Idempotency-Key`），而确认弹窗自己写着「充值即时入账且无撤销路径」；响应丢失后重试会**重复入账**。

---

# 已排查、判定无问题（避免以后重复劳动）

以下由分块审查得出，**主审未逐条复核**，仅作为「这些地方已经看过」的记录：

- **鉴权无漏网**：`main.ts:77` 全局守卫注册方式可取到实例（`@UseGuards(JwtAuthGuard)` 会把类注册进模块的 injectables）；`@Public()` 只出现在 health、wx-login（双闸）、支付回调（V3 验签）、dev-login、以及只读的 shop/product/category/membership 查询上；后台接口全部走 `assertAdmin`（要求 `role === 2`）；后台与小程序会话键（`session:admin:` / `session:`）分离，不会串号。
- **JWT 不可伪造、不校过期的问题不存在**：`verifyToken` 未指定 `algorithms` 时 jsonwebtoken v9 会把 HMAC 密钥限制在 HS256/384/512（`alg: none` 被拒）；`exp` 由 `JWT_EXPIRES_IN` 写入；登出删 Redis 会话确实立即失效。
- **限流 IP 维度不可伪造**：nginx 用 `$proxy_add_x_forwarded_for`，`trust proxy: 1` 下取的是 nginx 追加的真实 IP（伪造 XFF 无效）。敏感池正则与实际路由一致。
- **加解密合规**：AES 是 CBC + 每字段随机 16 字节 IV（非固定 IV），密钥长度 < 32 拒启。
- **微信支付 V3 签名合规**：签名串拼装（`METHOD\nURL\ntimestamp\nnonce\nbody\n`）、回调验签串（`timestamp\nnonce\nbody\n`）、GCM authTag 切分、`signPayParams` 均与规范一致，且已有 `wxpay-v3.spec.ts` 覆盖。回调无时间戳新鲜度校验属欠缺，但下游有 status 门闩 + tradeNo 幂等，重放无害。
- **健康检查不泄露**：只返回 `{ ok, ts }`，DB / Redis 详情只进日志。
- **队列重试是有限的**：notify 4 次 / 退避、material 5 次，无无限重试。
- **部分时间工具自洽**：`beijingStartOfDay`、`beijingMonthRange`、`beijingMonthsAgo`、`hhmmOfUtcTime` 口径自洽且 `beijing-time.spec.ts` 已覆盖（**但 `beijingDateOnlyToUtc` 未覆盖，见 P1-2**）。
- **后台无密码落地**：登录只把账号写进 localStorage 且会抹掉旧版遗留的 `password` 字段；全项目 **0 处** `dangerouslySetInnerHTML`；token 过期统一由 `api/index.ts:10-21,37-52` 处理且防跳循环。
- **小程序配置正确**：`config.ts:19-28` 按 `wx.getAccountInfoSync().envVersion` 选择，`develop` → 本地、`trial` / `release` → `https://api.23isok.online`，**没有把开发地址带进正式版**。
- **两条零依赖守卫通过**：`scripts/check-miniprogram.mjs`、`scripts/check-contract-drift.mjs` 均无报错（错误码 13 项、认证码 20001/20002/20003 一致）。

---

# 建议修复顺序

## 第一批：真金白银（改动都很小）

| 顺序 | 条目 | 说明 |
|---|---|---|
| 1 | **P0-3** | 组合单回调重投 → 误报线下退款。唯一能直接让店主主动退错钱的路径，修复只需加 1 行短路 |
| 2 | **P0-1 + P0-2** | 满额券与生日券的限领口径 + 档位推进绑定 `created` 结果。确定发生、持续发生、不可补发 |
| 3 | **P0-5** | 组合单退款补 `payMethod === 2` 拦截（1 行） |
| 4 | **P0-7 + P0-8** | 收银台 / 小程序下单的防重复提交（各 1-2 行） |
| 5 | **P0-4** | 积分 / 次数分支接住幂等返回值（与券分支对齐） |
| 6 | **P0-6** | 混合单满减券门槛基数传错（1 行） |

## 第二批：系统可用性与安全

| 顺序 | 条目 | 说明 |
|---|---|---|
| 7 | **P1-1** | 幂等中间件补 `.catch()` + 进程级 `unhandledRejection` 兜底 |
| 8 | **P1-2** | `beijingDateOnlyToUtc` 去掉 `d - 1`，并补测试 |
| 9 | **P1-3** | 限流改用 `req.path` |
| 10 | **P1-4** | JWT 守卫区分「凭证无效(401)」与「Redis 故障(503)」 |
| 11 | **P1-5** | 非业务异常返回固定文案 |
| 12 | **P1-6** | 微信外呼统一加超时 |

## 第三批：需要并发测试或真机才能确认

P1-7、P1-8、P1-9、P2-1、P2-2 —— 建议先各写一个能复现的测试（并发 / 真机），确认后再改。

## 第四批：体验与一致性

P2-3 ~ P2-12。

---

## 备注

- 本文档所有结论均基于**静态阅读代码**（另加 P1-1、P1-2 两条的可执行实验），**没有部署、没有压测、没有真机验证**。
- 标 ⚠️ 的条目在下结论前建议先按各自「验证方法」复现一次，避免误修。
- 修完任何一条，建议顺手补一个能拦住它的测试 —— 本清单里至少 P1-2、P0-3、P0-4、P0-6 都是「现有测试没覆盖到所以漏了」的典型。
