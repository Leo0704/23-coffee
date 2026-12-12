-- 今日推荐可配：商品加推荐标记列（后台商品编辑勾选；小程序「今日推荐」分类与首页今日推荐只显示勾选的商品）
ALTER TABLE `products` ADD COLUMN `is_recommend` INT NOT NULL DEFAULT 0;
