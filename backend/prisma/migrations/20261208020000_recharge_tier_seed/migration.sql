-- 会员体系 v3：充值入会是唯一的入会路径，但充值档位原先只能在后台手工建；
-- 全新库若一条档位都没有，会员页会显示「暂无充值」，顾客永远入不了会。
-- 这里只在「一条档位都没有」时种入 100/300/500 三档（已有配置不覆盖，可幂等重跑）。
INSERT INTO `recharge_tiers` (`amount`, `sort_order`, `is_active`, `created_at`)
SELECT * FROM (
  SELECT 10000 AS amount, 10 AS sort_order, 1 AS is_active, CURRENT_TIMESTAMP(3) AS created_at
  UNION ALL SELECT 30000, 20, 1, CURRENT_TIMESTAMP(3)
  UNION ALL SELECT 50000, 30, 1, CURRENT_TIMESTAMP(3)
) AS seed
WHERE NOT EXISTS (SELECT 1 FROM `recharge_tiers`);
