-- orders.delivery_fee 与 freight_amount 自建单起就存同一个值（重复列），全仓无读取方。
-- 运费唯一口径 = freight_amount；未上线，直接删重复列，可幂等重跑。
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'delivery_fee');
SET @ddl := IF(@have = 1, 'ALTER TABLE `orders` DROP COLUMN `delivery_fee`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
