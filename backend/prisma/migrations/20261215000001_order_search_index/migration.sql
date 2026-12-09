-- 订单搜索从 contains 改为前缀匹配：给取餐码加索引（订单号已有 unique 索引）。
CREATE INDEX `orders_pickup_code_idx` ON `orders`(`pickup_code`);
