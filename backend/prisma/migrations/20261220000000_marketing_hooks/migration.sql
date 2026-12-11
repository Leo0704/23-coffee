-- 营销钩子：首页活动位 / 新人首单抽奖 / 邀请双向奖励 / 召回提醒 / 前端埋点。
-- 只加表加列；存量用户 newcomer_ticket_granted=0，但发券时还会校验「此前没有实付订单」，老客不会被误发。
ALTER TABLE `users` ADD COLUMN `newcomer_ticket_granted` INT NOT NULL DEFAULT 0;
ALTER TABLE `users` ADD COLUMN `benefit_remind_at` DATETIME(3) NULL;

CREATE TABLE `marketing_config` (
  `id` INT NOT NULL DEFAULT 1,
  `banners` JSON NULL,
  `newcomer_lottery_mode` INT NOT NULL DEFAULT 2,
  `invitee_bonus_cups` INT NOT NULL DEFAULT 1,
  `share_title` VARCHAR(64) NULL,
  `share_image` VARCHAR(255) NULL,
  `remind_enabled` INT NOT NULL DEFAULT 1,
  `remind_idle_days` INT NOT NULL DEFAULT 3,
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `track_events` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NULL,
  `anon_id` VARCHAR(40) NULL,
  `event` VARCHAR(48) NOT NULL,
  `page` VARCHAR(64) NULL,
  `props` JSON NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `track_events_event_created_at_idx`(`event`, `created_at`),
  INDEX `track_events_created_at_idx`(`created_at`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
