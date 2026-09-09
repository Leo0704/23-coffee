-- CreateTable
CREATE TABLE `users` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `openid` VARCHAR(64) NOT NULL,
    `unionid` VARCHAR(64) NULL,
    `role` INTEGER NOT NULL DEFAULT 1,
    `nickname` VARCHAR(64) NULL,
    `avatar` VARCHAR(255) NULL,
    `invitation_code` VARCHAR(16) NOT NULL,
    `phone_encrypted` VARCHAR(255) NULL,
    `phone_hash` VARCHAR(64) NULL,
    `phone_tail` VARCHAR(4) NULL,
    `gender` INTEGER NOT NULL DEFAULT 0,
    `status` INTEGER NOT NULL DEFAULT 1,
    `last_login_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `merged_into_id` INTEGER NULL,

    UNIQUE INDEX `users_openid_key`(`openid`),
    UNIQUE INDEX `users_invitation_code_key`(`invitation_code`),
    INDEX `users_phone_hash_idx`(`phone_hash`),
    INDEX `users_phone_tail_idx`(`phone_tail`),
    INDEX `users_role_status_idx`(`role`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `addresses` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `receiver` VARCHAR(64) NOT NULL,
    `phone_encrypted` VARCHAR(255) NOT NULL,
    `province` VARCHAR(32) NOT NULL,
    `city` VARCHAR(32) NOT NULL,
    `district` VARCHAR(32) NOT NULL,
    `detail` VARCHAR(255) NOT NULL,
    `longitude` DECIMAL(10, 7) NULL,
    `latitude` DECIMAL(10, 7) NULL,
    `tag` VARCHAR(32) NULL,
    `is_default` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `addresses_user_id_idx`(`user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `shops` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `baker_id` INTEGER NOT NULL,
    `name` VARCHAR(64) NOT NULL,
    `cover` VARCHAR(255) NOT NULL,
    `city` VARCHAR(32) NOT NULL,
    `address` VARCHAR(255) NULL,
    `longitude` DECIMAL(10, 7) NULL,
    `latitude` DECIMAL(10, 7) NULL,
    `status` INTEGER NOT NULL DEFAULT 1,
    `contact_phone` VARCHAR(32) NOT NULL,
    `wechat` VARCHAR(64) NULL,
    `min_book_hours` INTEGER NOT NULL DEFAULT 24,
    `pickup_slots` JSON NULL,
    `pickup_start` TIME NULL,
    `pickup_end` TIME NULL,
    `delivery_radius_km` DECIMAL(5, 2) NULL,
    `delivery_fee_within_1` INTEGER NULL,
    `delivery_fee_1_to_3` INTEGER NULL,
    `delivery_fee_from_3` INTEGER NULL,
    `min_delivery_amount` INTEGER NULL,
    `total_orders` INTEGER NOT NULL DEFAULT 0,
    `avg_rating` DECIMAL(3, 2) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `shops_baker_id_key`(`baker_id`),
    INDEX `shops_status_city_idx`(`status`, `city`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `shop_capacity_daily` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `shop_id` INTEGER NOT NULL,
    `date` DATE NOT NULL,
    `max_capacity` INTEGER NOT NULL,
    `used_count` INTEGER NOT NULL DEFAULT 0,
    `closed` INTEGER NOT NULL DEFAULT 0,
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `shop_capacity_daily_shop_id_date_key`(`shop_id`, `date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `categories` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `shop_id` INTEGER NOT NULL,
    `parent_id` INTEGER NULL,
    `name` VARCHAR(64) NOT NULL,
    `weekday` INTEGER NULL,
    `preorder` INTEGER NOT NULL DEFAULT 0,
    `made_now` INTEGER NOT NULL DEFAULT 0,
    `sugar_ice` INTEGER NOT NULL DEFAULT 0,
    `contact_only` INTEGER NOT NULL DEFAULT 0,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `is_active` INTEGER NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `categories_shop_id_parent_id_sort_order_idx`(`shop_id`, `parent_id`, `sort_order`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `products` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `shop_id` INTEGER NOT NULL,
    `name` VARCHAR(128) NOT NULL,
    `category_id` INTEGER NULL,
    `description` TEXT NULL,
    `main_images` JSON NOT NULL,
    `base_price` INTEGER NOT NULL,
    `stock` INTEGER NULL,
    `daily_quota` INTEGER NULL,
    `spec_type` INTEGER NOT NULL,
    `spec_config` JSON NULL,
    `sugar_ice` INTEGER NOT NULL DEFAULT 0,
    `contact_only` INTEGER NOT NULL DEFAULT 0,
    `is_active` INTEGER NOT NULL DEFAULT 1,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `sales_count` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `products_shop_id_is_active_sort_order_idx`(`shop_id`, `is_active`, `sort_order`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `stock_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `product_id` INTEGER NOT NULL,
    `change_amount` INTEGER NOT NULL,
    `after_amount` INTEGER NOT NULL,
    `reason` VARCHAR(32) NOT NULL,
    `order_id` INTEGER NULL,
    `operator_id` INTEGER NULL,
    `note` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `stock_logs_product_id_created_at_idx`(`product_id`, `created_at` DESC),
    INDEX `stock_logs_order_id_idx`(`order_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `orders` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `order_no` VARCHAR(32) NOT NULL,
    `user_id` INTEGER NOT NULL,
    `shop_id` INTEGER NOT NULL,
    `status` INTEGER NOT NULL DEFAULT 1,
    `pickup_date` DATE NOT NULL,
    `pickup_time_start` TIME NULL,
    `pickup_time_end` TIME NULL,
    `delivery_type` INTEGER NOT NULL,
    `serve_type` INTEGER NOT NULL DEFAULT 2,
    `delivery_fee` INTEGER NOT NULL DEFAULT 0,
    `address_snapshot` JSON NULL,
    `receiver_name` VARCHAR(64) NULL,
    `receiver_phone_encrypted` VARCHAR(255) NULL,
    `pickup_code` VARCHAR(8) NOT NULL,
    `group_id` INTEGER NULL,
    `material_settled` INTEGER NOT NULL DEFAULT 0,
    `material_refunded` INTEGER NOT NULL DEFAULT 0,
    `total_amount` INTEGER NOT NULL,
    `freight_amount` INTEGER NOT NULL DEFAULT 0,
    `final_amount` INTEGER NOT NULL,
    `paid_amount` INTEGER NULL,
    `pay_method` INTEGER NULL,
    `pay_time` DATETIME(3) NULL,
    `pay_trade_no` VARCHAR(64) NULL,
    `notes` TEXT NULL,
    `completed_at` DATETIME(3) NULL,
    `cancelled_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,

    UNIQUE INDEX `orders_order_no_key`(`order_no`),
    INDEX `orders_user_id_status_created_at_idx`(`user_id`, `status`, `created_at` DESC),
    INDEX `orders_shop_id_status_pickup_date_idx`(`shop_id`, `status`, `pickup_date`),
    INDEX `orders_status_pickup_date_idx`(`status`, `pickup_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `order_groups` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `group_no` VARCHAR(32) NOT NULL,
    `user_id` INTEGER NOT NULL,
    `shop_id` INTEGER NOT NULL,
    `status` INTEGER NOT NULL DEFAULT 1,
    `delivery_type` INTEGER NOT NULL,
    `serve_type` INTEGER NOT NULL DEFAULT 2,
    `goods_amount` INTEGER NOT NULL DEFAULT 0,
    `freight_amount` INTEGER NOT NULL DEFAULT 0,
    `final_amount` INTEGER NOT NULL,
    `paid_amount` INTEGER NULL,
    `pay_method` INTEGER NULL,
    `pay_time` DATETIME(3) NULL,
    `pay_trade_no` VARCHAR(64) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `order_groups_group_no_key`(`group_no`),
    INDEX `order_groups_user_id_created_at_idx`(`user_id`, `created_at` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `order_items` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `order_id` INTEGER NOT NULL,
    `product_id` INTEGER NOT NULL,
    `product_snapshot` JSON NOT NULL,
    `spec_name` VARCHAR(64) NULL,
    `custom_options` JSON NULL,
    `qty` INTEGER NOT NULL,
    `unit_price` INTEGER NOT NULL,
    `subtotal` INTEGER NOT NULL,

    INDEX `order_items_order_id_idx`(`order_id`),
    INDEX `order_items_product_id_idx`(`product_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `order_status_log` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `order_id` INTEGER NOT NULL,
    `from_status` INTEGER NULL,
    `to_status` INTEGER NULL,
    `operator_id` INTEGER NULL,
    `operator_type` INTEGER NOT NULL,
    `note` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `order_status_log_order_id_created_at_idx`(`order_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notifications` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `type` INTEGER NOT NULL,
    `title` VARCHAR(128) NOT NULL,
    `content` VARCHAR(500) NULL,
    `link` VARCHAR(255) NULL,
    `related_id` INTEGER NULL,
    `is_read` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `notifications_user_id_is_read_created_at_idx`(`user_id`, `is_read`, `created_at` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `payment_transactions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `order_id` INTEGER NOT NULL,
    `user_id` INTEGER NOT NULL,
    `type` INTEGER NOT NULL,
    `amount` INTEGER NOT NULL,
    `trade_no` VARCHAR(64) NOT NULL,
    `status` INTEGER NOT NULL DEFAULT 1,
    `finished_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `payment_transactions_trade_no_key`(`trade_no`),
    INDEX `payment_transactions_order_id_type_idx`(`order_id`, `type`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `materials` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(64) NOT NULL,
    `unit` VARCHAR(16) NOT NULL,
    `stock` DECIMAL(12, 2) NOT NULL,
    `alert_threshold` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `alerted` INTEGER NOT NULL DEFAULT 0,
    `isActive` INTEGER NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `product_materials` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `product_id` INTEGER NOT NULL,
    `material_id` INTEGER NOT NULL,
    `qty_per_unit` DECIMAL(10, 2) NOT NULL,
    `scene` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `product_materials_material_id_idx`(`material_id`),
    UNIQUE INDEX `product_materials_product_id_material_id_key`(`product_id`, `material_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `material_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `material_id` INTEGER NOT NULL,
    `change_amount` DECIMAL(65, 30) NOT NULL,
    `after_amount` DECIMAL(65, 30) NOT NULL,
    `reason` VARCHAR(32) NOT NULL,
    `order_id` INTEGER NULL,
    `operator_id` INTEGER NULL,
    `note` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `material_logs_material_id_created_at_idx`(`material_id`, `created_at` DESC),
    INDEX `material_logs_order_id_idx`(`order_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `manual_refunds` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `order_id` INTEGER NULL,
    `group_id` INTEGER NULL,
    `ref_no` VARCHAR(32) NOT NULL,
    `amount` INTEGER NOT NULL,
    `note` VARCHAR(255) NULL,
    `operator_id` INTEGER NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `manual_refunds_order_id_idx`(`order_id`),
    INDEX `manual_refunds_group_id_idx`(`group_id`),
    INDEX `manual_refunds_created_at_idx`(`created_at`),
    UNIQUE INDEX `manual_refunds_order_id_key`(`order_id`),
    UNIQUE INDEX `manual_refunds_group_id_key`(`group_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `addresses` ADD CONSTRAINT `addresses_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `shop_capacity_daily` ADD CONSTRAINT `shop_capacity_daily_shop_id_fkey` FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `categories` ADD CONSTRAINT `categories_shop_id_fkey` FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `products` ADD CONSTRAINT `products_category_id_fkey` FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `products` ADD CONSTRAINT `products_shop_id_fkey` FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stock_logs` ADD CONSTRAINT `stock_logs_product_id_fkey` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `orders` ADD CONSTRAINT `orders_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `orders` ADD CONSTRAINT `orders_shop_id_fkey` FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `orders` ADD CONSTRAINT `orders_group_id_fkey` FOREIGN KEY (`group_id`) REFERENCES `order_groups`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `order_items` ADD CONSTRAINT `order_items_order_id_fkey` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `order_items` ADD CONSTRAINT `order_items_product_id_fkey` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `order_status_log` ADD CONSTRAINT `order_status_log_order_id_fkey` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payment_transactions` ADD CONSTRAINT `payment_transactions_order_id_fkey` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

