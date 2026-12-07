-- 会员体系 v3：充值门槛会员 + 每单立减 + 免费杯 + 抽奖返余额（月预算池）
-- 系统未上线，旧玩法（9 折 / 券奖品 / 积分抽奖）直接删配置，不留兼容。
-- 所有加列都带存在性判断，历史库列状态不齐也能幂等重跑。

-- ① 会员资格：discount_tier（9 折）→ member_level（0/1 会员）
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'member_level');
SET @ddl := IF(@have = 0, 'ALTER TABLE `users` ADD COLUMN `member_level` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 老 9 折资格（discount_tier=1）平移成会员，避免已充值的用户掉权益
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'discount_tier');
SET @ddl := IF(@have = 1, 'UPDATE `users` SET `member_level` = 1 WHERE `discount_tier` > 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'discount_tier');
SET @ddl := IF(@have = 1, 'ALTER TABLE `users` DROP COLUMN `discount_tier`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ② 商品：会员免费杯可选标签
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'free_cup_eligible');
SET @ddl := IF(@have = 0, 'ALTER TABLE `products` ADD COLUMN `free_cup_eligible` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ③ 订单：本单用掉几张免费杯
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'free_cup_count');
SET @ddl := IF(@have = 0, 'ALTER TABLE `orders` ADD COLUMN `free_cup_count` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ④ 抽奖配置：月度奖池比例（万分比）
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_configs' AND COLUMN_NAME = 'margin_rate_bp');
SET @ddl := IF(@have = 0, 'ALTER TABLE `lottery_configs` ADD COLUMN `margin_rate_bp` INT NOT NULL DEFAULT 6000', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_configs' AND COLUMN_NAME = 'extract_rate_bp');
SET @ddl := IF(@have = 0, 'ALTER TABLE `lottery_configs` ADD COLUMN `extract_rate_bp` INT NOT NULL DEFAULT 800', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ⑤ 奖品：立减/免单/神秘奖的金额字段
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_prizes' AND COLUMN_NAME = 'amount_cents');
SET @ddl := IF(@have = 0, 'ALTER TABLE `lottery_prizes` ADD COLUMN `amount_cents` INT NULL', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_prizes' AND COLUMN_NAME = 'min_cents');
SET @ddl := IF(@have = 0, 'ALTER TABLE `lottery_prizes` ADD COLUMN `min_cents` INT NULL', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_prizes' AND COLUMN_NAME = 'max_cents');
SET @ddl := IF(@have = 0, 'ALTER TABLE `lottery_prizes` ADD COLUMN `max_cents` INT NULL', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_prizes' AND COLUMN_NAME = 'cap_cents');
SET @ddl := IF(@have = 0, 'ALTER TABLE `lottery_prizes` ADD COLUMN `cap_cents` INT NULL', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 旧奖池是「券/积分」奖品，语义已被新类型替换：清空重种（未上线，无顾客领过）
DELETE FROM `lottery_prizes`;

-- 先拆外键，再删列（MySQL 不允许删被 FK 引用的列）
SET @havefk := (SELECT COUNT(1) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_prizes'
    AND CONSTRAINT_NAME = 'lottery_prizes_coupon_id_fkey' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
SET @ddl := IF(@havefk = 1, 'ALTER TABLE `lottery_prizes` DROP FOREIGN KEY `lottery_prizes_coupon_id_fkey`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_prizes' AND COLUMN_NAME = 'coupon_id');
SET @ddl := IF(@have = 1, 'ALTER TABLE `lottery_prizes` DROP COLUMN `coupon_id`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_prizes' AND COLUMN_NAME = 'points_amount');
SET @ddl := IF(@have = 1, 'ALTER TABLE `lottery_prizes` DROP COLUMN `points_amount`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ⑥ 新表：会员参数 / 免费杯 / 抽奖门票 / 月预算池 / 抽奖台账
CREATE TABLE IF NOT EXISTS `member_config` (
  `id` INT NOT NULL DEFAULT 1,
  `member_threshold_cents` INT NOT NULL DEFAULT 10000,
  `order_off_cents` INT NOT NULL DEFAULT 200,
  `free_cup_cap_cents` INT NOT NULL DEFAULT 3000,
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `member_config` (`id`, `member_threshold_cents`, `order_off_cents`, `free_cup_cap_cents`)
VALUES (1, 10000, 200, 3000)
ON DUPLICATE KEY UPDATE `updated_at` = CURRENT_TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS `free_cups` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `source` VARCHAR(32) NOT NULL,
  `event_key` VARCHAR(80) NULL,
  `status` INT NOT NULL DEFAULT 1,
  `used_order_id` INT NULL,
  `used_at` DATETIME(3) NULL,
  `remark` VARCHAR(120) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `free_cups_event_key_key` (`event_key`),
  KEY `free_cups_user_id_status_idx` (`user_id`, `status`),
  KEY `free_cups_used_order_id_idx` (`used_order_id`),
  CONSTRAINT `free_cups_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `lottery_tickets` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `order_id` INT NULL,
  `status` INT NOT NULL DEFAULT 1,
  `used_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `lottery_tickets_order_id_key` (`order_id`),
  KEY `lottery_tickets_user_id_status_idx` (`user_id`, `status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `lottery_budgets` (
  `month` VARCHAR(7) NOT NULL,
  `accrued_cents` INT NOT NULL DEFAULT 0,
  `used_cents` INT NOT NULL DEFAULT 0,
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`month`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `lottery_draw_logs` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `order_id` INT NULL,
  `prize_id` INT NULL,
  `prize_name` VARCHAR(64) NOT NULL,
  `prize_type` INT NOT NULL DEFAULT 3,
  `amount_cents` INT NOT NULL DEFAULT 0,
  `month` VARCHAR(7) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `lottery_draw_logs_user_id_created_at_idx` (`user_id`, `created_at`),
  KEY `lottery_draw_logs_order_id_idx` (`order_id`),
  KEY `lottery_draw_logs_month_idx` (`month`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ⑦ 旧玩法规则下线（注册送分/消费返分/拉新发券/充值赠券/充值解锁 9 折）
DELETE FROM `grant_rules` WHERE `scene` IN ('register', 'consume_points', 'referral', 'recharge_gift', 'recharge_discount');

-- 充值档位不再赠券
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharge_tiers' AND COLUMN_NAME = 'coupon_id');
SET @ddl := IF(@have = 1, 'UPDATE `recharge_tiers` SET `coupon_id` = NULL', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ⑧ 默认奖池（按客单价 20 元、毛利 60%、提取 8% 估算：100 单预算 96 元，期望成本约 76 元）
INSERT INTO `lottery_prizes` (`name`, `type`, `amount_cents`, `min_cents`, `max_cents`, `cap_cents`, `weight`, `stock`, `enabled`, `sort_order`, `created_at`, `updated_at`)
VALUES
  ('立减 2 元', 0, 200, NULL, NULL, NULL, 10, NULL, 1, 10, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)),
  ('立减 5 元', 0, 500, NULL, NULL, NULL, 3, NULL, 1, 20, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)),
  ('本单免单', 1, NULL, NULL, NULL, 5000, 1, NULL, 1, 30, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)),
  ('神秘奖 1~20 元', 2, NULL, 100, 2000, NULL, 2, NULL, 1, 40, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3));
