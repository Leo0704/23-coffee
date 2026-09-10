-- 会员营销第 0 批：列可能已存在（残留库）或全新库：按列补齐，已存在则跳过。
-- Prisma 迁移不支持 DELIMITER；用「单语句过程体」写法（无需 BEGIN/END）。
DROP PROCEDURE IF EXISTS `membership_add_col`;
CREATE PROCEDURE `membership_add_col`(IN p_table VARCHAR(64), IN p_col VARCHAR(64), IN p_def TEXT)
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND COLUMN_NAME = p_col
  ) THEN
    SET @ddl = CONCAT('ALTER TABLE `', p_table, '` ADD COLUMN `', p_col, '` ', p_def);
    PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
  END IF;

CALL membership_add_col('users', 'invited_by', 'INT NULL');
CALL membership_add_col('users', 'points', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('users', 'balance', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('users', 'birthday', 'DATE NULL');
CALL membership_add_col('users', 'birthday_modify_count', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('users', 'paid_amount_accum', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('users', 'coupon_milestone_level', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('users', 'milestone_window_key', 'VARCHAR(32) NULL');
CALL membership_add_col('users', 'milestone_window_accum', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('users', 'milestone_window_level', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('users', 'invite_reward_done', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('users', 'invite_reward_coupon_id', 'INT NULL');
CALL membership_add_col('users', 'lottery_chances', 'INT NOT NULL DEFAULT 0');

SET @idx := (SELECT COUNT(1) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND INDEX_NAME = 'users_invited_by_idx');
SET @ddl := IF(@idx = 0, 'CREATE INDEX `users_invited_by_idx` ON `users`(`invited_by`)', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CALL membership_add_col('orders', 'redeem_item_id', 'INT NULL');
CALL membership_add_col('orders', 'coupon_id', 'INT NULL');
CALL membership_add_col('orders', 'points_used', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('orders', 'points_earned', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('orders', 'lottery_granted', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('orders', 'accum_posted', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('orders', 'member_settled', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('orders', 'discount_amount', 'INT NOT NULL DEFAULT 0');

CALL membership_add_col('order_groups', 'discount_amount', 'INT NOT NULL DEFAULT 0');
CALL membership_add_col('order_groups', 'coupon_id', 'INT NULL');
CALL membership_add_col('order_groups', 'points_used', 'INT NOT NULL DEFAULT 0');

DROP PROCEDURE IF EXISTS `membership_add_col`;

CREATE TABLE `coupons` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(64) NOT NULL,
  `type` INT NOT NULL,
  `threshold_cents` INT NULL,
  `discount_cents` INT NOT NULL DEFAULT 0,
  `discount_rate` DECIMAL(4, 2) NULL,
  `scope` JSON NULL,
  `valid_days` INT NOT NULL,
  `total_quota` INT NULL,
  `remaining` INT NULL,
  `per_user_limit` INT NOT NULL DEFAULT 1,
  `sponsor` INT NOT NULL DEFAULT 1,
  `shop_id` INT NULL,
  `expires_at` DATETIME(3) NULL,
  `is_active` INT NOT NULL DEFAULT 1,
  `show_in_member` INT NOT NULL DEFAULT 0,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `grant_rules` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `scene` VARCHAR(32) NOT NULL,
  `is_active` INT NOT NULL DEFAULT 1,
  `start_at` DATETIME(3) NULL,
  `end_at` DATETIME(3) NULL,
  `reward_type` INT NOT NULL,
  `coupon_id` INT NULL,
  `points_amount` INT NULL,
  `params` JSON NULL,
  `custom_title` VARCHAR(32) NULL,
  `custom_desc` VARCHAR(200) NULL,
  `sort_order` INT NOT NULL DEFAULT 0,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  UNIQUE INDEX `grant_rules_scene_key`(`scene`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `grant_logs` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `source` VARCHAR(32) NOT NULL,
  `user_id` INT NOT NULL,
  `order_id` INT NULL,
  `recharge_id` INT NULL,
  `event_key` VARCHAR(80) NULL,
  `reward_type` INT NOT NULL,
  `coupon_id` INT NULL,
  `user_coupon_id` INT NULL,
  `points_amount` INT NULL,
  `chances_amount` INT NULL,
  `remark` VARCHAR(120) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `grant_logs_event_key_key`(`event_key`),
  INDEX `grant_logs_source_user_id_created_at_idx`(`source`, `user_id`, `created_at` DESC),
  INDEX `grant_logs_order_id_idx`(`order_id`),
  INDEX `grant_logs_recharge_id_idx`(`recharge_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `user_coupons` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `coupon_id` INT NOT NULL,
  `status` INT NOT NULL DEFAULT 1,
  `used_at` DATETIME(3) NULL,
  `used_order_id` INT NULL,
  `valid_from` DATETIME(3) NOT NULL,
  `valid_to` DATETIME(3) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `user_coupons_user_id_status_valid_to_idx`(`user_id`, `status`, `valid_to`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `point_logs` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `amount` INT NOT NULL,
  `type` INT NOT NULL,
  `order_id` INT NULL,
  `remark` VARCHAR(255) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `point_logs_user_id_created_at_idx`(`user_id`, `created_at` DESC),
  INDEX `point_logs_order_id_idx`(`order_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `balance_logs` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `amount` INT NOT NULL,
  `type` INT NOT NULL,
  `order_id` INT NULL,
  `operator_id` INT NULL,
  `remark` VARCHAR(255) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `balance_logs_user_id_created_at_idx`(`user_id`, `created_at` DESC),
  INDEX `balance_logs_order_id_idx`(`order_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `lottery_configs` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `enabled` INT NOT NULL DEFAULT 0,
  `draw_cost_type` INT NOT NULL DEFAULT 0,
  `draw_cost_points` INT NOT NULL DEFAULT 100,
  `chances_on_register` INT NOT NULL DEFAULT 1,
  `chances_per_order` INT NOT NULL DEFAULT 1,
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `lottery_prizes` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(64) NOT NULL,
  `type` INT NOT NULL,
  `coupon_id` INT NULL,
  `points_amount` INT NULL,
  `weight` INT NOT NULL DEFAULT 10,
  `enabled` INT NOT NULL DEFAULT 1,
  `sort_order` INT NOT NULL DEFAULT 0,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  INDEX `lottery_prizes_enabled_sort_order_idx`(`enabled`, `sort_order`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `recharge_orders` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `recharge_no` VARCHAR(32) NOT NULL,
  `user_id` INT NOT NULL,
  `amount` INT NOT NULL,
  `status` INT NOT NULL DEFAULT 1,
  `pay_trade_no` VARCHAR(64) NULL,
  `pay_time` DATETIME(3) NULL,
  `tier_id` INT NULL,
  `coupon_id` INT NULL,
  `gift_count` INT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  UNIQUE INDEX `recharge_orders_recharge_no_key`(`recharge_no`),
  INDEX `recharge_orders_user_id_created_at_idx`(`user_id`, `created_at` DESC),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `recharge_tiers` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `amount` INT NOT NULL,
  `coupon_id` INT NULL,
  `gift_count` INT NOT NULL DEFAULT 1,
  `sort_order` INT NOT NULL DEFAULT 0,
  `is_active` INT NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `redeem_items` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `shop_id` INT NOT NULL,
  `product_id` INT NOT NULL,
  `spec_name` VARCHAR(64) NULL,
  `points_cost` INT NOT NULL,
  `sort_order` INT NOT NULL DEFAULT 0,
  `is_active` INT NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `grant_rules` ADD CONSTRAINT `grant_rules_coupon_id_fkey` FOREIGN KEY (`coupon_id`) REFERENCES `coupons`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `grant_logs` ADD CONSTRAINT `grant_logs_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `user_coupons` ADD CONSTRAINT `user_coupons_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `user_coupons` ADD CONSTRAINT `user_coupons_coupon_id_fkey` FOREIGN KEY (`coupon_id`) REFERENCES `coupons`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `point_logs` ADD CONSTRAINT `point_logs_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `balance_logs` ADD CONSTRAINT `balance_logs_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `lottery_prizes` ADD CONSTRAINT `lottery_prizes_coupon_id_fkey` FOREIGN KEY (`coupon_id`) REFERENCES `coupons`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- 幂等种子：示例券（面额对上写死文案）
INSERT INTO `coupons` (`name`, `type`, `threshold_cents`, `discount_cents`, `discount_rate`, `valid_days`, `per_user_limit`, `sponsor`, `is_active`, `show_in_member`, `created_at`)
SELECT '满额3元券', 2, NULL, 300, NULL, 30, 2, 1, 1, 1, CURRENT_TIMESTAMP(3)
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `coupons` WHERE `name` = '满额3元券');

INSERT INTO `coupons` (`name`, `type`, `threshold_cents`, `discount_cents`, `discount_rate`, `valid_days`, `per_user_limit`, `sponsor`, `is_active`, `show_in_member`, `created_at`)
SELECT '老带新6元券', 2, NULL, 600, NULL, 30, 5, 1, 1, 1, CURRENT_TIMESTAMP(3)
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `coupons` WHERE `name` = '老带新6元券');

INSERT INTO `coupons` (`name`, `type`, `threshold_cents`, `discount_cents`, `discount_rate`, `valid_days`, `per_user_limit`, `sponsor`, `is_active`, `show_in_member`, `created_at`)
SELECT '生日88折券', 5, NULL, 0, 0.88, 7, 1, 1, 1, 1, CURRENT_TIMESTAMP(3)
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `coupons` WHERE `name` = '生日88折券');

INSERT INTO `grant_rules` (`scene`, `is_active`, `reward_type`, `coupon_id`, `points_amount`, `params`, `sort_order`, `created_at`, `updated_at`)
SELECT 'milestone', 1, 1, c.id, NULL, JSON_OBJECT('stepCents', 10000, 'monthlyCap', 2), 10, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM `coupons` c WHERE c.name = '满额3元券'
AND NOT EXISTS (SELECT 1 FROM `grant_rules` WHERE `scene` = 'milestone');

INSERT INTO `grant_rules` (`scene`, `is_active`, `reward_type`, `coupon_id`, `points_amount`, `params`, `sort_order`, `created_at`, `updated_at`)
SELECT 'referral', 1, 1, c.id, NULL, JSON_OBJECT('monthlyCap', 5), 20, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM `coupons` c WHERE c.name = '老带新6元券'
AND NOT EXISTS (SELECT 1 FROM `grant_rules` WHERE `scene` = 'referral');

INSERT INTO `grant_rules` (`scene`, `is_active`, `reward_type`, `coupon_id`, `points_amount`, `params`, `sort_order`, `created_at`, `updated_at`)
SELECT 'birthday', 1, 1, c.id, NULL, JSON_OBJECT('daysBefore', 3, 'validDays', 7), 30, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM `coupons` c WHERE c.name = '生日88折券'
AND NOT EXISTS (SELECT 1 FROM `grant_rules` WHERE `scene` = 'birthday');

INSERT INTO `grant_rules` (`scene`, `is_active`, `reward_type`, `coupon_id`, `points_amount`, `params`, `sort_order`, `created_at`, `updated_at`)
SELECT 'register', 1, 2, NULL, 50, JSON_OBJECT(), 0, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `grant_rules` WHERE `scene` = 'register');

INSERT INTO `grant_rules` (`scene`, `is_active`, `reward_type`, `coupon_id`, `points_amount`, `params`, `sort_order`, `created_at`, `updated_at`)
SELECT 'consume_points', 1, 2, NULL, 1, JSON_OBJECT('centsPerPoint', 100), 40, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `grant_rules` WHERE `scene` = 'consume_points');

INSERT INTO `lottery_configs` (`enabled`, `draw_cost_type`, `draw_cost_points`, `chances_on_register`, `chances_per_order`, `updated_at`)
SELECT 0, 0, 100, 1, 1, CURRENT_TIMESTAMP(3)
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `lottery_configs`);
