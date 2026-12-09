-- 咖啡豆不进入耗材和库存管理：清掉按旧示例建错的咖啡豆耗材及其配方行。
-- 只清名字明确指向咖啡豆的耗材（'%咖啡豆%' / '%coffee bean%'），不误伤豆奶/豆浆/红豆等真耗材。
-- 历史流水（material_logs）保留对账，不动；豆子品种选择（shops.bean*_name/extra）是顾客选项，不动。
DELETE pm FROM `product_materials` pm
  JOIN `materials` m ON m.id = pm.material_id
  WHERE m.name LIKE '%咖啡豆%'
     OR LOWER(m.name) LIKE '%coffee bean%';

UPDATE `materials`
   SET `deleted_at` = NOW(3), `isActive` = 0
 WHERE `deleted_at` IS NULL
   AND (name LIKE '%咖啡豆%' OR LOWER(name) LIKE '%coffee bean%');
