-- 堂食桌码：给店铺加「桌数」，给订单加「桌号」。
-- 沿用 20260910000000_membership_base 的幂等写法：列可能已存在（残留库重跑）或全新库，
-- 存在即跳过，保证 `prisma migrate deploy` 在任何历史状态下都能完整重建。
DROP PROCEDURE IF EXISTS `dine_table_add_col`;
CREATE PROCEDURE `dine_table_add_col`(IN p_table VARCHAR(64), IN p_col VARCHAR(64), IN p_def TEXT)
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND COLUMN_NAME = p_col
  ) THEN
    SET @ddl = CONCAT('ALTER TABLE `', p_table, '` ADD COLUMN `', p_col, '` ', p_def);
    PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
  END IF;

-- 桌数默认 0 = 未启用桌码：存量店铺升级后行为完全不变（顾客端不会带桌号，后端也不校验）
CALL `dine_table_add_col`('shops', 'table_count', 'INT NOT NULL DEFAULT 0');

-- 桌号可空：只有扫桌码的堂食单才有值；打包/外卖/收银台手工单保持 NULL
CALL `dine_table_add_col`('orders', 'table_no', 'INT NULL DEFAULT NULL');

DROP PROCEDURE IF EXISTS `dine_table_add_col`;

-- 按桌查单（“3 号桌今天下了几单”）：与既有索引同样带幂等保护，避免残留库重跑时报 Duplicate key
SET @idx := (SELECT COUNT(1) FROM information_schema.STATISTICS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND INDEX_NAME = 'orders_shop_id_table_no_created_at_idx');
SET @ddl := IF(@idx = 0,
  'CREATE INDEX `orders_shop_id_table_no_created_at_idx` ON `orders`(`shop_id`, `table_no`, `created_at` DESC)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;