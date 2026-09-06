/**
 * e2e 测试库初始化种子（纯 JS，node 直接跑，不依赖 ts-node）：
 *  - 管理员用户（role=2，openid=admin-root，id=1）
 *  - 主店（bakerId=1, status=1）——后台登录/下单链路都 findFirst(status=1) 这家
 * 幂等：可重复执行。
 * 用法：DATABASE_URL=mysql://... node test/seed.js
 */
const { PrismaClient } = require('@prisma/client');

async function main() {
  const prisma = new PrismaClient();
  const u = await prisma.user.upsert({
    where: { openid: 'admin-root' },
    update: { role: 2 },
    create: { openid: 'admin-root', role: 2, invitationCode: 'ADMINROOT1' },
  });
  const shop = await prisma.shop.upsert({
    where: { bakerId: u.id },
    update: { status: 1 },
    create: {
      bakerId: u.id,
      name: '测试主店',
      contactPhone: '13800000000',
      status: 1,
      city: '上海',
      cover: '',
    },
  });
  console.log(`[seed] admin user id=${u.id}, main shop id=${shop.id}`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
