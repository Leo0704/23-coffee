-- 小店不做退款功能：删除线下人工退款登记台账。
-- 保留 Order.materialRefunded 列（本迁移不动列，降低回滚风险），代码不再写它。
DROP TABLE IF EXISTS `manual_refunds`;
