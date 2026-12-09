-- 会员立减口径改为「每杯减」：大分类可单独关闭参与（甜品/生日蛋糕不参与）。
-- 默认 1（参与）：存量分类保持现有行为，店主自己把甜品关掉即可。
ALTER TABLE `categories` ADD COLUMN `member_off_eligible` INT NOT NULL DEFAULT 1;
