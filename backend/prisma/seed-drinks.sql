-- 按店里「二三咖啡」菜单补饮品；果茶为自拟
SET NAMES utf8mb4;

UPDATE categories SET name='经典咖啡', made_now=1, sugar_ice=1, preorder=0 WHERE id=36;

INSERT INTO categories (shop_id, parent_id, name, weekday, preorder, made_now, sugar_ice, redeemable, contact_only, sort_order, is_active, created_at)
SELECT 1, 31, '风味拿铁', NULL, 0, 1, 1, 0, 0, 2, 1, NOW(3) FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM categories WHERE shop_id=1 AND parent_id=31 AND name='风味拿铁');

INSERT INTO categories (shop_id, parent_id, name, weekday, preorder, made_now, sugar_ice, redeemable, contact_only, sort_order, is_active, created_at)
SELECT 1, 31, '风味美式', NULL, 0, 1, 1, 0, 0, 3, 1, NOW(3) FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM categories WHERE shop_id=1 AND parent_id=31 AND name='风味美式');

INSERT INTO categories (shop_id, parent_id, name, weekday, preorder, made_now, sugar_ice, redeemable, contact_only, sort_order, is_active, created_at)
SELECT 1, 32, '无咖啡', NULL, 0, 1, 1, 0, 0, 1, 1, NOW(3) FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM categories WHERE shop_id=1 AND parent_id=32 AND name='无咖啡');

INSERT INTO categories (shop_id, parent_id, name, weekday, preorder, made_now, sugar_ice, redeemable, contact_only, sort_order, is_active, created_at)
SELECT 1, 33, '当季果茶', NULL, 0, 1, 1, 0, 0, 1, 1, NOW(3) FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM categories WHERE shop_id=1 AND parent_id=33 AND name='当季果茶');

-- 美式按菜单：18 元，冰/热，无杯型规格
UPDATE products SET
  name='美式',
  base_price=1800,
  spec_type=1,
  spec_config=NULL,
  description='冰/热 均可',
  stock=NULL,
  sugar_ice=1,
  sort_order=1
WHERE id=87;

-- 经典咖啡
INSERT INTO products (shop_id, name, category_id, description, main_images, base_price, stock, spec_type, spec_config, sugar_ice, redeemable, contact_only, is_active, sort_order, sales_count, created_at, updated_at)
SELECT 1, n, (SELECT id FROM categories WHERE shop_id=1 AND parent_id=31 AND name='经典咖啡' LIMIT 1), d, CAST('[]' AS JSON), p, NULL, 1, NULL, 1, 0, 0, 1, s, 0, NOW(3), NOW(3)
FROM (
  SELECT '拿铁' n, '冰/热 均可' d, 2300 p, 2 s UNION ALL
  SELECT '澳白', '仅热', 2300, 3 UNION ALL
  SELECT '卡布奇诺', '仅热', 2300, 4 UNION ALL
  SELECT 'Dirty', '仅冰', 2300, 5 UNION ALL
  SELECT '摩卡', '冰/热 均可', 2500, 6 UNION ALL
  SELECT '阿芙佳朵', '仅冰', 3000, 7 UNION ALL
  SELECT '一豆两喝', '一份豆子，美式+浓缩', 2500, 8
) t
WHERE NOT EXISTS (SELECT 1 FROM products WHERE shop_id=1 AND name=t.n);

-- 风味拿铁
INSERT INTO products (shop_id, name, category_id, description, main_images, base_price, stock, spec_type, spec_config, sugar_ice, redeemable, contact_only, is_active, sort_order, sales_count, created_at, updated_at)
SELECT 1, n, (SELECT id FROM categories WHERE shop_id=1 AND parent_id=31 AND name='风味拿铁' LIMIT 1), d, CAST('[]' AS JSON), p, NULL, 1, NULL, 1, 0, 0, 1, s, 0, NOW(3), NOW(3)
FROM (
  SELECT '卡美罗焦糖拿铁' n, '冰/热 均可' d, 2600 p, 1 s UNION ALL
  SELECT '黄油拿铁', '冰/热 均可', 2600, 2 UNION ALL
  SELECT '桂花酒酿拿铁', '冰/热 均可', 2600, 3 UNION ALL
  SELECT '苹果肉桂拿铁', '仅热', 2600, 4 UNION ALL
  SELECT '维也纳咖啡', '冰/热 均可', 2600, 5 UNION ALL
  SELECT '生椰拿铁', '冰/热 均可', 2600, 6 UNION ALL
  SELECT '燕麦拿铁', '冰/热 均可', 2600, 7 UNION ALL
  SELECT '桂花拿铁', '冰/热 均可', 2600, 8 UNION ALL
  SELECT '冰摇红茶拿铁', '仅冰', 2600, 9
) t
WHERE NOT EXISTS (SELECT 1 FROM products WHERE shop_id=1 AND name=t.n);

-- 风味美式
INSERT INTO products (shop_id, name, category_id, description, main_images, base_price, stock, spec_type, spec_config, sugar_ice, redeemable, contact_only, is_active, sort_order, sales_count, created_at, updated_at)
SELECT 1, n, (SELECT id FROM categories WHERE shop_id=1 AND parent_id=31 AND name='风味美式' LIMIT 1), d, CAST('[]' AS JSON), p, NULL, 1, NULL, 1, 0, 0, 1, s, 0, NOW(3), NOW(3)
FROM (
  SELECT '流沙美式' n, '冰/热 均可' d, 2000 p, 1 s UNION ALL
  SELECT '橙C美式', '冰/热 均可', 2300, 2 UNION ALL
  SELECT '凤梨美式', '冰/热 均可', 2300, 3 UNION ALL
  SELECT '芭乐美式', '仅冰', 2300, 4 UNION ALL
  SELECT '话梅气泡美式', '仅冰', 2300, 5 UNION ALL
  SELECT '冰葡气泡美式', '仅冰', 2300, 6
) t
WHERE NOT EXISTS (SELECT 1 FROM products WHERE shop_id=1 AND name=t.n);

-- 无咖啡
INSERT INTO products (shop_id, name, category_id, description, main_images, base_price, stock, spec_type, spec_config, sugar_ice, redeemable, contact_only, is_active, sort_order, sales_count, created_at, updated_at)
SELECT 1, n, (SELECT id FROM categories WHERE shop_id=1 AND parent_id=32 AND name='无咖啡' LIMIT 1), d, CAST('[]' AS JSON), p, NULL, 1, NULL, 1, 0, 0, 1, s, 0, NOW(3), NOW(3)
FROM (
  SELECT '抹茶牛奶' n, '冰/热 均可' d, 2300 p, 1 s UNION ALL
  SELECT '可可牛奶', '冰/热 均可', 2300, 2 UNION ALL
  SELECT '抹茶莓莓牛乳', '冰/热 均可', 2500, 3 UNION ALL
  SELECT '话梅椰子糖', '仅冰', 2300, 4 UNION ALL
  SELECT '话梅气泡水', '仅冰', 1800, 5
) t
WHERE NOT EXISTS (SELECT 1 FROM products WHERE shop_id=1 AND name=t.n);

-- 果茶（自拟）
INSERT INTO products (shop_id, name, category_id, description, main_images, base_price, stock, spec_type, spec_config, sugar_ice, redeemable, contact_only, is_active, sort_order, sales_count, created_at, updated_at)
SELECT 1, n, (SELECT id FROM categories WHERE shop_id=1 AND parent_id=33 AND name='当季果茶' LIMIT 1), d, CAST('[]' AS JSON), p, NULL, 1, NULL, 1, 0, 0, 1, s, 0, NOW(3), NOW(3)
FROM (
  SELECT '满杯红柚' n, '仅冰 · 红柚果粒' d, 2300 p, 1 s UNION ALL
  SELECT '暴打柠檬茶', '仅冰', 2000, 2 UNION ALL
  SELECT '青提爆柠', '仅冰', 2300, 3 UNION ALL
  SELECT '百香双响炮', '仅冰 · 百香果+柠檬', 2300, 4 UNION ALL
  SELECT '杨枝甘露', '仅冰 · 芒果椰奶西米', 2600, 5 UNION ALL
  SELECT '荔枝乌龙', '仅冰', 2300, 6
) t
WHERE NOT EXISTS (SELECT 1 FROM products WHERE shop_id=1 AND name=t.n);
