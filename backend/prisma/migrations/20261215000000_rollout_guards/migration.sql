-- 上线闸门（每杯立减 + 洗牌盲盒）：
-- 1) 旧奖池的权重/库存不再参与开奖；先关掉活动，等店主按新箱配置确认后手动开启。
-- 2) 每杯立减会放大让利；存量分类先设为「不参与」，店主在后台逐个开启，避免上线即多让利。
-- 3) 没有封顶的旧免单先停用；免单必须设置封顶金额，避免无上限返现。
UPDATE `lottery_configs` SET `enabled` = 0;
UPDATE `categories` SET `member_off_eligible` = 0;
UPDATE `lottery_prizes`
   SET `enabled` = 0
 WHERE `type` = 1 AND (`cap_cents` IS NULL OR `cap_cents` <= 0);
