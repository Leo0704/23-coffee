-- AlterTable
ALTER TABLE `order_groups` ADD COLUMN `discount_amount` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `growth_awarded` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `member_discount` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `points_awarded` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `used_coupon_id` INTEGER NULL,
    ADD COLUMN `used_points` INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `orders` ADD COLUMN `discount_amount` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `growth_awarded` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `member_discount` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `points_awarded` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `used_coupon_id` INTEGER NULL,
    ADD COLUMN `used_points` INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE `member_levels` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(32) NOT NULL,
    `threshold` INTEGER NOT NULL DEFAULT 0,
    `discount_rate` INTEGER NOT NULL DEFAULT 100,
    `benefits` JSON NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `is_active` INTEGER NOT NULL DEFAULT 1,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `member_accounts` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `points` INTEGER NOT NULL DEFAULT 0,
    `points_occupied` INTEGER NOT NULL DEFAULT 0,
    `growth_value` INTEGER NOT NULL DEFAULT 0,
    `level_id` INTEGER NOT NULL,
    `total_spent` INTEGER NOT NULL DEFAULT 0,
    `birthday` DATE NULL,
    `status` INTEGER NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `member_accounts_user_id_key`(`user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `point_transactions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `member_id` INTEGER NOT NULL,
    `user_id` INTEGER NOT NULL,
    `change_amount` INTEGER NOT NULL,
    `after_amount` INTEGER NOT NULL,
    `reason` VARCHAR(32) NOT NULL,
    `order_id` INTEGER NULL,
    `group_id` INTEGER NULL,
    `rule_id` INTEGER NULL,
    `operator_id` INTEGER NULL,
    `expire_at` DATETIME(3) NULL,
    `note` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `point_transactions_user_id_created_at_idx`(`user_id`, `created_at` DESC),
    INDEX `point_transactions_order_id_idx`(`order_id`),
    INDEX `point_transactions_group_id_idx`(`group_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `growth_transactions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `member_id` INTEGER NOT NULL,
    `user_id` INTEGER NOT NULL,
    `change_amount` INTEGER NOT NULL,
    `after_amount` INTEGER NOT NULL,
    `reason` VARCHAR(32) NOT NULL,
    `order_id` INTEGER NULL,
    `group_id` INTEGER NULL,
    `rule_id` INTEGER NULL,
    `operator_id` INTEGER NULL,
    `note` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `growth_transactions_user_id_created_at_idx`(`user_id`, `created_at` DESC),
    INDEX `growth_transactions_order_id_idx`(`order_id`),
    INDEX `growth_transactions_group_id_idx`(`group_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `membership_rules` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(64) NOT NULL,
    `event` VARCHAR(32) NOT NULL,
    `phase` VARCHAR(16) NOT NULL,
    `schema_version` INTEGER NOT NULL DEFAULT 1,
    `conditions` JSON NOT NULL,
    `actions` JSON NOT NULL,
    `priority` INTEGER NOT NULL DEFAULT 100,
    `stackable` INTEGER NOT NULL DEFAULT 1,
    `status` INTEGER NOT NULL DEFAULT 1,
    `start_at` DATETIME(3) NULL,
    `end_at` DATETIME(3) NULL,
    `per_user_limit` INTEGER NULL,
    `daily_limit` INTEGER NULL,
    `total_budget` INTEGER NULL,
    `used_count` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `membership_rules_event_status_idx`(`event`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `rule_execution_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `rule_id` INTEGER NOT NULL,
    `user_id` INTEGER NOT NULL,
    `event` VARCHAR(32) NOT NULL,
    `biz_id` VARCHAR(64) NOT NULL,
    `order_id` INTEGER NULL,
    `group_id` INTEGER NULL,
    `idempotency_key` VARCHAR(128) NOT NULL,
    `actions_snapshot` JSON NOT NULL,
    `result` INTEGER NOT NULL,
    `skip_reason` VARCHAR(64) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `rule_execution_logs_idempotency_key_key`(`idempotency_key`),
    INDEX `rule_execution_logs_result_created_at_idx`(`result`, `created_at`),
    INDEX `rule_execution_logs_user_id_event_idx`(`user_id`, `event`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `member_accounts` ADD CONSTRAINT `member_accounts_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `member_accounts` ADD CONSTRAINT `member_accounts_level_id_fkey` FOREIGN KEY (`level_id`) REFERENCES `member_levels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


-- CreateTable
CREATE TABLE `coupon_templates` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(64) NOT NULL,
    `type` INTEGER NOT NULL,
    `threshold` INTEGER NOT NULL DEFAULT 0,
    `value` INTEGER NOT NULL,
    `max_discount` INTEGER NULL,
    `valid_type` INTEGER NOT NULL DEFAULT 1,
    `valid_start` DATETIME(3) NULL,
    `valid_end` DATETIME(3) NULL,
    `valid_days` INTEGER NULL,
    `total_limit` INTEGER NULL,
    `per_limit` INTEGER NULL,
    `issued_count` INTEGER NOT NULL DEFAULT 0,
    `scope` JSON NULL,
    `stackable` INTEGER NOT NULL DEFAULT 1,
    `is_active` INTEGER NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `member_coupons` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `template_id` INTEGER NOT NULL,
    `status` INTEGER NOT NULL DEFAULT 1,
    `source` VARCHAR(16) NOT NULL DEFAULT 'manual',
    `rule_id` INTEGER NULL,
    `operator_id` INTEGER NULL,
    `obtained_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expire_at` DATETIME(3) NOT NULL,
    `occupied_order_id` INTEGER NULL,
    `used_at` DATETIME(3) NULL,
    `used_order_id` INTEGER NULL,
    `used_group_id` INTEGER NULL,

    INDEX `member_coupons_user_id_status_idx`(`user_id`, `status`),
    INDEX `member_coupons_template_id_idx`(`template_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `member_tags` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(32) NOT NULL,
    `color` VARCHAR(16) NOT NULL DEFAULT '#1C4F9C',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `member_tag_relations` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `tag_id` INTEGER NOT NULL,
    `source` VARCHAR(16) NOT NULL DEFAULT 'manual',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `member_tag_relations_user_id_tag_id_key`(`user_id`, `tag_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `membership_config` (
    `key` VARCHAR(64) NOT NULL,
    `value` JSON NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `member_coupons` ADD CONSTRAINT `member_coupons_template_id_fkey` FOREIGN KEY (`template_id`) REFERENCES `coupon_templates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `member_tag_relations` ADD CONSTRAINT `member_tag_relations_tag_id_fkey` FOREIGN KEY (`tag_id`) REFERENCES `member_tags`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
