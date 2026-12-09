-- 洗牌盲盒：固定配比的签箱 + 实物礼品领取。
-- 旧权重、库存和月预算字段保留作历史兼容，但不再参与开奖。
ALTER TABLE `lottery_prizes`
  ADD COLUMN `gift_desc` VARCHAR(120) NULL,
  ADD COLUMN `box_count` INT NOT NULL DEFAULT 1;

-- 「谢谢参与」不再允许作为新奖池的一项；旧记录和旧中奖台账保留。
UPDATE `lottery_prizes` SET `enabled` = 0 WHERE `type` = 3;

CREATE TABLE `lottery_boxes` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `round` INT NOT NULL,
  `total_slots` INT NOT NULL,
  `remaining_slots` INT NOT NULL,
  `status` INT NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `lottery_boxes_round_key` (`round`),
  INDEX `lottery_boxes_status_idx` (`status`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `lottery_box_slots` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `box_id` INT NOT NULL,
  `slot_no` INT NOT NULL,
  `prize_id` INT NULL,
  `prize_type` INT NOT NULL,
  `prize_snapshot` JSON NOT NULL,
  `status` INT NOT NULL DEFAULT 1,
  `user_id` INT NULL,
  `order_id` INT NULL,
  `drawn_at` DATETIME(3) NULL,
  UNIQUE INDEX `lottery_box_slots_box_id_slot_no_key` (`box_id`, `slot_no`),
  INDEX `lottery_box_slots_box_id_status_slot_no_idx` (`box_id`, `status`, `slot_no`),
  INDEX `lottery_box_slots_user_id_status_idx` (`user_id`, `status`),
  PRIMARY KEY (`id`),
  CONSTRAINT `lottery_box_slots_box_id_fkey`
    FOREIGN KEY (`box_id`) REFERENCES `lottery_boxes` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `lottery_draw_logs`
  ADD COLUMN `box_slot_id` INT NULL,
  ADD COLUMN `gift_desc` VARCHAR(120) NULL,
  ADD COLUMN `gift_status` INT NOT NULL DEFAULT 0,
  ADD COLUMN `claimed_at` DATETIME(3) NULL,
  ADD UNIQUE INDEX `lottery_draw_logs_box_slot_id_key` (`box_slot_id`),
  ADD INDEX `lottery_draw_logs_user_id_gift_status_created_at_idx` (`user_id`, `gift_status`, `created_at` DESC);
