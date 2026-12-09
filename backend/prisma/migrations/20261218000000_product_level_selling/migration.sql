-- 商品级卖法落位（优化二三期）：销售方式(stock_mode)与预约(preorder)从小分类实时继承改为商品级权威值。
-- 回填口径：按商品当前所属小分类的 made_now/preorder 快照，与改造前实时读取完全等价。
-- 无分类存量按现行口径：stock 为 NULL 视为现做(stock_mode=1)，其余记库存(2)。
-- 分类列 sugar_ice/made_now/contact_only/preorder 保留，仅作新建商品预填模板，不再同步存量。
ALTER TABLE `products` ADD COLUMN `stock_mode` INT NOT NULL DEFAULT 2;
ALTER TABLE `products` ADD COLUMN `preorder` INT NOT NULL DEFAULT 0;

UPDATE `products` p
  JOIN `categories` c ON c.id = p.category_id
   SET p.stock_mode = IF(c.made_now = 1, 1, 2),
       p.preorder = IF(c.preorder = 1, 1, 0)
 WHERE p.category_id IS NOT NULL;

UPDATE `products`
   SET `stock_mode` = 1
 WHERE `category_id` IS NULL AND `stock` IS NULL;
