-- 会员体系 v2：删除「满额送券」「生日礼」；新增「充值解锁永久 9 折」（资格位 discount_tier）。
-- 未上线系统，直接删列删数据，不留兼容。
-- 删列用条件动态 SQL（PREPARE 是普通语句，Prisma 的迁移执行器支持；裸 DROP COLUMN 对
-- 不存在的列会报 1091，而历史库的列存在状态不齐，脚本必须可幂等重跑）。

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'birthday');
SET @ddl := IF(@have = 1, 'ALTER TABLE `users` DROP COLUMN `birthday`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'birthday_modify_count');
SET @ddl := IF(@have = 1, 'ALTER TABLE `users` DROP COLUMN `birthday_modify_count`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'paid_amount_accum');
SET @ddl := IF(@have = 1, 'ALTER TABLE `users` DROP COLUMN `paid_amount_accum`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'coupon_milestone_level');
SET @ddl := IF(@have = 1, 'ALTER TABLE `users` DROP COLUMN `coupon_milestone_level`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'milestone_window_key');
SET @ddl := IF(@have = 1, 'ALTER TABLE `users` DROP COLUMN `milestone_window_key`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'milestone_window_accum');
SET @ddl := IF(@have = 1, 'ALTER TABLE `users` DROP COLUMN `milestone_window_accum`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'milestone_window_level');
SET @ddl := IF(@have = 1, 'ALTER TABLE `users` DROP COLUMN `milestone_window_level`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'discount_tier');
SET @ddl := IF(@have = 0, 'ALTER TABLE `users` ADD COLUMN `discount_tier` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'accum_posted');
SET @ddl := IF(@have = 1, 'ALTER TABLE `orders` DROP COLUMN `accum_posted`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 满额/生日相关规则与券模板一并清理（先记下规则引用的券 id 再删，防改名后漏删）
CREATE TEMPORARY TABLE `_v2_orphan_coupons` AS
  SELECT DISTINCT `coupon_id` FROM `grant_rules` WHERE `scene` IN ('milestone', 'birthday') AND `coupon_id` IS NOT NULL;
DELETE FROM `grant_rules` WHERE `scene` IN ('milestone', 'birthday');
DELETE FROM `grant_logs` WHERE `source` IN ('milestone', 'birthday');
DELETE FROM `coupons` WHERE `id` IN (SELECT `coupon_id` FROM `_v2_orphan_coupons`);
DROP TEMPORARY TABLE `_v2_orphan_coupons`;

-- 会员 9 折规则种子（门槛默认 200 元，后台可改 params.thresholdCents）
INSERT INTO `grant_rules` (`scene`, `is_active`, `reward_type`, `coupon_id`, `points_amount`, `params`, `sort_order`, `created_at`, `updated_at`)
SELECT 'recharge_discount', 1, 0, NULL, NULL, JSON_OBJECT('thresholdCents', 20000), 15, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `grant_rules` WHERE `scene` = 'recharge_discount');
