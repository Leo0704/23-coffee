-- 商品选项改版：杯型/冰热/豆子/糖度，去掉冰量。
-- 全列默认 0，存量数据行为不变（豆子=未选、杯型=不分、冰热沿用商品上已有的 temp_option）。
-- 幂等写法：列/索引存在即跳过，残留库重跑不报错。

-- ① 店铺：大杯统一加价 + 两个豆子的名字/加价（老板在「店铺设置」填一次）
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shops' AND COLUMN_NAME = 'large_cup_extra');
SET @ddl := IF(@have = 0, 'ALTER TABLE `shops` ADD COLUMN `large_cup_extra` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shops' AND COLUMN_NAME = 'bean1_name');
SET @ddl := IF(@have = 0, 'ALTER TABLE `shops` ADD COLUMN `bean1_name` VARCHAR(32) NULL', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shops' AND COLUMN_NAME = 'bean1_extra');
SET @ddl := IF(@have = 0, 'ALTER TABLE `shops` ADD COLUMN `bean1_extra` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shops' AND COLUMN_NAME = 'bean2_name');
SET @ddl := IF(@have = 0, 'ALTER TABLE `shops` ADD COLUMN `bean2_name` VARCHAR(32) NULL', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shops' AND COLUMN_NAME = 'bean2_extra');
SET @ddl := IF(@have = 0, 'ALTER TABLE `shops` ADD COLUMN `bean2_extra` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ② 商品：杯型 / 豆子选项（冰热 temp_option 上轮已加，这里只把语义扩到 3=只有热）
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'cup_size');
SET @ddl := IF(@have = 0, 'ALTER TABLE `products` ADD COLUMN `cup_size` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'bean_option');
SET @ddl := IF(@have = 0, 'ALTER TABLE `products` ADD COLUMN `bean_option` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ③ 分类：冰热不再由分类决定（同一分类里可能既有只冰又有只热），能力下沉到商品
--    先确保商品已经继承了分类的旧值，再删列，避免丢配置。
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'categories' AND COLUMN_NAME = 'temp_option');
SET @ddl := IF(@have = 1,
  'UPDATE `products` p JOIN `categories` c ON p.category_id = c.id SET p.temp_option = c.temp_option WHERE p.temp_option = 0 AND c.temp_option <> 0',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'categories' AND COLUMN_NAME = 'temp_option');
SET @ddl := IF(@have = 1, 'ALTER TABLE `categories` DROP COLUMN `temp_option`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ④ 订单项：去掉冰量（去冰/少冰/标准不再让顾客选），加豆子
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'order_items' AND COLUMN_NAME = 'bean');
SET @ddl := IF(@have = 0, 'ALTER TABLE `order_items` ADD COLUMN `bean` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'order_items' AND COLUMN_NAME = 'bean_name');
SET @ddl := IF(@have = 0, 'ALTER TABLE `order_items` ADD COLUMN `bean_name` VARCHAR(32) NULL', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'order_items' AND COLUMN_NAME = 'ice_level');
SET @ddl := IF(@have = 1, 'ALTER TABLE `order_items` DROP COLUMN `ice_level`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
