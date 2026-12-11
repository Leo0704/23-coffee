-- 耗材/配方功能已整体下线（模块、队列、后台页面均已删除），清理残留表与死列。
-- 代码已无任何引用（products 删除事务只清 stock_logs，不再写配方表）。
DROP TABLE IF EXISTS `product_materials`;
DROP TABLE IF EXISTS `material_logs`;
DROP TABLE IF EXISTS `materials`;
ALTER TABLE `orders` DROP COLUMN `material_settled`;
ALTER TABLE `orders` DROP COLUMN `material_refunded`;
