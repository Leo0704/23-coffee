-- 会员体系 v3 清理：优惠券 / 积分 / 兑换 / 发放规则整套下线，删表删列。
-- 系统未上线，直接删；所有操作带存在性判断，可幂等重跑。

-- ① 先删子表（有外键指向 coupons），再删 coupons
DROP TABLE IF EXISTS `user_coupons`;
DROP TABLE IF EXISTS `grant_rules`;
DROP TABLE IF EXISTS `grant_logs`;
DROP TABLE IF EXISTS `point_logs`;
DROP TABLE IF EXISTS `redeem_items`;
DROP TABLE IF EXISTS `coupons`;

-- ② 删列（helper：存在才删）
-- users：积分 / 旧拉新标记 / 旧抽奖次数
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'points');
SET @ddl := IF(@have = 1, 'ALTER TABLE `users` DROP COLUMN `points`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'invite_reward_done');
SET @ddl := IF(@have = 1, 'ALTER TABLE `users` DROP COLUMN `invite_reward_done`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'invite_reward_coupon_id');
SET @ddl := IF(@have = 1, 'ALTER TABLE `users` DROP COLUMN `invite_reward_coupon_id`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'lottery_chances');
SET @ddl := IF(@have = 1, 'ALTER TABLE `users` DROP COLUMN `lottery_chances`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- orders：券 / 积分 / 兑换单标记
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'coupon_id');
SET @ddl := IF(@have = 1, 'ALTER TABLE `orders` DROP COLUMN `coupon_id`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'points_used');
SET @ddl := IF(@have = 1, 'ALTER TABLE `orders` DROP COLUMN `points_used`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'points_earned');
SET @ddl := IF(@have = 1, 'ALTER TABLE `orders` DROP COLUMN `points_earned`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'redeem_item_id');
SET @ddl := IF(@have = 1, 'ALTER TABLE `orders` DROP COLUMN `redeem_item_id`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- order_groups：券 / 积分
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'order_groups' AND COLUMN_NAME = 'coupon_id');
SET @ddl := IF(@have = 1, 'ALTER TABLE `order_groups` DROP COLUMN `coupon_id`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'order_groups' AND COLUMN_NAME = 'points_used');
SET @ddl := IF(@have = 1, 'ALTER TABLE `order_groups` DROP COLUMN `points_used`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 充值：赠券快照
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharge_orders' AND COLUMN_NAME = 'coupon_id');
SET @ddl := IF(@have = 1, 'ALTER TABLE `recharge_orders` DROP COLUMN `coupon_id`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharge_orders' AND COLUMN_NAME = 'gift_count');
SET @ddl := IF(@have = 1, 'ALTER TABLE `recharge_orders` DROP COLUMN `gift_count`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharge_tiers' AND COLUMN_NAME = 'coupon_id');
SET @ddl := IF(@have = 1, 'ALTER TABLE `recharge_tiers` DROP COLUMN `coupon_id`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharge_tiers' AND COLUMN_NAME = 'gift_count');
SET @ddl := IF(@have = 1, 'ALTER TABLE `recharge_tiers` DROP COLUMN `gift_count`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
