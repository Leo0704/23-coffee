-- 星期供应甜品的预约截止点（全店统一）：未来取货的星期品单，须在取货日前一天截止时刻前下单。
-- 只加列不回填：空值由代码按 18:00 兜底，店主在「店铺设置」里改时刻。
ALTER TABLE `shops` ADD COLUMN `weekday_cutoff` VARCHAR(5) NULL;
