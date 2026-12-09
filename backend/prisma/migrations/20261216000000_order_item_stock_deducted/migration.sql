-- 预约单不占到店现货：记录下单时是否真的扣过库存。
-- 存量订单一律记为 1（旧逻辑对非 null 库存都扣过），保证取消时照旧回补。
ALTER TABLE `order_items` ADD COLUMN `stock_deducted` INT NOT NULL DEFAULT 1;
