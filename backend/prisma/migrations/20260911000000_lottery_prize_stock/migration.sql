-- P0-1：给抽奖奖品加「份数库存」维度。
-- 沿用 20260910000000_membership_base 的幂等写法：列可能已存在（残留库重跑）或全新库，
-- 存在即跳过，保证 `prisma migrate deploy` 在任何历史状态下都能完整重建。
DROP PROCEDURE IF EXISTS `lottery_prize_add_col`;
CREATE PROCEDURE `lottery_prize_add_col`(IN p_table VARCHAR(64), IN p_col VARCHAR(64), IN p_def TEXT)
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND COLUMN_NAME = p_col
  ) THEN
    SET @ddl = CONCAT('ALTER TABLE `', p_table, '` ADD COLUMN `', p_col, '` ', p_def);
    PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
  END IF;

-- stock: NULL = 不限量（与既有语义兼容：线上已有奖品不加限制，避免升级当天把奖池清空）
CALL `lottery_prize_add_col`('lottery_prizes', 'stock', 'INT NULL DEFAULT NULL');

DROP PROCEDURE IF EXISTS `lottery_prize_add_col`;
