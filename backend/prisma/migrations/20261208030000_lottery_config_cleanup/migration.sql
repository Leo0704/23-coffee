-- 抽奖配留下 4 个已无代码读取的旧列（积分抽奖/注册送次数/每单送 N 次）。
-- v3 规则固定：会员每笔实付订单 1 张抽奖券，配额不可配。未上线，直接删列。
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_configs' AND COLUMN_NAME = 'draw_cost_type');
SET @ddl := IF(@have = 1, 'ALTER TABLE `lottery_configs` DROP COLUMN `draw_cost_type`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_configs' AND COLUMN_NAME = 'draw_cost_points');
SET @ddl := IF(@have = 1, 'ALTER TABLE `lottery_configs` DROP COLUMN `draw_cost_points`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_configs' AND COLUMN_NAME = 'chances_on_register');
SET @ddl := IF(@have = 1, 'ALTER TABLE `lottery_configs` DROP COLUMN `chances_on_register`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lottery_configs' AND COLUMN_NAME = 'chances_per_order');
SET @ddl := IF(@have = 1, 'ALTER TABLE `lottery_configs` DROP COLUMN `chances_per_order`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
