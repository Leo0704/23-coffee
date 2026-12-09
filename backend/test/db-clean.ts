/**
 * e2e 测试公共清库原语（原为 4 份拷贝，且存在随机失败）。
 *
 * 为什么整段必须跑在同一个事务里：
 * `SET FOREIGN_KEY_CHECKS=0` 是**连接级**（session）变量，只对执行它的那一条连接生效。
 * 而「被别的表用外键引用的父表」，即使子表已被清空，TRUNCATE 仍会报
 *   1701 Cannot truncate a table referenced in a foreign key constraint
 * ——外键约束本身还在，不会因为子表空了就消失。所以这个开关必须真的生效。
 *
 * Prisma 的连接池不保证连续语句复用同一条连接：应用内含后台任务 / worker 并发查库时，
 * 池里会有多条连接，开关可能设在 A 号连接、TRUNCATE 却跑到 B 号连接，外键照旧拦人。
 * 证据：CI 同一次运行里，三份**完全相同**（校验码一致）的拷贝各跑一遍，
 * 同一份清库逻辑原来抄了三份：一次跑下来有通过的、有报 1701 的，排查很久才发现是连接问题。
 * 放进 `$transaction` 后 Prisma 全程固定同一条连接，开关必然对每条 TRUNCATE 生效。
 */
import { PrismaService } from '../src/common/prisma/prisma.service';

/** 全部业务表。TRUNCATE 前会关闭外键检查，因此列表顺序不影响正确性。 */
export const ALL_TEST_TABLES = [
  'order_status_log', 'payment_transactions', 'order_items', 'stock_logs',
  'notifications', 'orders', 'materials',
  'product_materials', 'material_logs', 'products', 'shop_capacity_daily',
  'categories', 'addresses', 'shops', 'users',
  'order_groups',
  'balance_logs',
  'recharge_orders', 'recharge_tiers',
  'lottery_box_slots', 'lottery_boxes', 'lottery_prizes', 'lottery_configs',
  'free_cups', 'lottery_tickets', 'lottery_budgets', 'lottery_draw_logs', 'member_config',
];

/**
 * 清空测试库中的业务表。
 * @param tables 要清空的表，默认全部业务表（顺序无关）
 */
export async function truncateAll(db: PrismaService, tables: string[] = ALL_TEST_TABLES) {
  await db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS=0');
      for (const t of tables) {
        await tx.$executeRawUnsafe(`TRUNCATE TABLE \`${t}\``);
      }
      await tx.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS=1');
    },
    // Prisma 默认事务超时 5s，对 28 条 TRUNCATE 偏紧；放宽以免在高负载 CI 上制造新的随机失败
    { timeout: 30_000 },
  );
}
