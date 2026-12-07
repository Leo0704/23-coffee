-- 冰热维度：让耗材扣料认识「热/冰」，同一杯拿铁的冰款可以多扣奶。
-- 全部新列默认 0，存量数据行为完全不变：
--   历史订单 temp=0 → 只命中 temp=0 的配方行；存量的配方行迁移后全是 temp=0（所有温度都计）。
-- 沿用既有幂等写法：列/索引存在即跳过，残留库重跑不报错。

-- ① 分类能力：0=不分冰热（默认）1=只有冰 2=冰/热都有
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'categories' AND COLUMN_NAME = 'temp_option');
SET @ddl := IF(@have = 0, 'ALTER TABLE `categories` ADD COLUMN `temp_option` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ② 商品：能力继承副本（照 sugar_ice 的套路，由后端从分类同步）
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'temp_option');
SET @ddl := IF(@have = 0, 'ALTER TABLE `products` ADD COLUMN `temp_option` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ③ 订单项：结构化冰热，扣料按它分组，不再猜 custom_options 里的备注文案
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'order_items' AND COLUMN_NAME = 'temp');
SET @ddl := IF(@have = 0, 'ALTER TABLE `order_items` ADD COLUMN `temp` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'order_items' AND COLUMN_NAME = 'ice_level');
SET @ddl := IF(@have = 0, 'ALTER TABLE `order_items` ADD COLUMN `ice_level` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ④ 配方：温度维度（0=所有温度 1=仅热 2=仅冰），允许「基础量 + 仅冰增量」叠加
SET @have := (SELECT COUNT(1) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_materials' AND COLUMN_NAME = 'temp');
SET @ddl := IF(@have = 0, 'ALTER TABLE `product_materials` ADD COLUMN `temp` INT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ⑤ 唯一键从 (product_id, material_id) 放宽到 (product_id, material_id, scene, temp)
--    否则同一耗材写不了「全部温度 + 仅冰」两行，也写不了「堂食/外带」两行。
--    注意：information_schema.STATISTICS 是「一个索引列一行」，两列索引 COUNT 是 2 不是 1 ——
--    判存在必须用 > 0，写 = 1 会静默漏掉 drop，旧唯一键残留会让叠加配方存不进去。
SET @idx := (SELECT COUNT(1) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_materials'
    AND INDEX_NAME = 'product_materials_product_id_material_id_key');
SET @ddl := IF(@idx > 0, 'ALTER TABLE `product_materials` DROP INDEX `product_materials_product_id_material_id_key`', 'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx := (SELECT COUNT(1) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_materials'
    AND INDEX_NAME = 'product_materials_product_id_material_id_scene_temp_key');
SET @ddl := IF(@idx = 0,
  'ALTER TABLE `product_materials` ADD UNIQUE INDEX `product_materials_product_id_material_id_scene_temp_key`(`product_id`, `material_id`, `scene`, `temp`)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
