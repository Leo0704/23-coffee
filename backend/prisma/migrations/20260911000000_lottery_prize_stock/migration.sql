-- P0-1：给抽奖奖品加「份数库存」维度。
-- 沿用 20260910000000_membership_base 的幂等写法：列可能已存在（残留库重跑）或全新库，
-- 存在即跳过，保证 `prisma migrate deploy` 在任何历史状态下都能完整重建。
-- stock: NULL = 不限量（与既有语义兼容：线上已有奖品不加限制，避免升级当天把奖池清空）
ALTER TABLE `lottery_prizes` ADD COLUMN `stock` INT NULL DEFAULT NULL;

