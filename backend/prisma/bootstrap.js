/**
 * 生产首次建库引导（纯 JS，node 直接跑，不依赖 ts-node/编译产物）：
 *   建「店主账号 + 主店(shop_id=1, status=1)」，后台登录与小程序下单链路都 findFirst(status=1) 这家店。
 * 幂等：重复执行安全——已存在主店时直接跳过；账号按 openid upsert。
 * 用法（首次部署，见《生产部署方案.md》第⑥步）：
 *   docker compose -f docker-compose.prod.yml exec app node prisma/bootstrap.js
 * 注意：只做「结构引导」，不塞任何演示商品/分类（菜单请在管理后台录入）。
 */
const { PrismaClient } = require('@prisma/client');

async function main() {
  const prisma = new PrismaClient();

  // 已有营业中的主店 → 说明不是首次建库，绝不重复造店
  const existing = await prisma.shop.findFirst({ where: { status: 1 } });
  if (existing) {
    console.log(`[bootstrap] 已存在主店 id=${existing.id}（${existing.name}），跳过建店。`);
    await prisma.$disconnect();
    return;
  }

  // 店主小程序账号的 openid：店主第一次用微信登录小程序后，后台「店铺信息」可改成真实账号；
  // 这里先用占位 openid 建角色(role=2)，保证后台登录可用、后续升级到真实店主号不丢数据。
  const openid = process.env.BOOTSTRAP_OPENID || 'admin-root';
  const name = process.env.BOOTSTRAP_SHOP_NAME || '23COFFEE 主店';
  const contactPhone = process.env.BOOTSTRAP_PHONE || '';

  const u = await prisma.user.upsert({
    where: { openid },
    update: { role: 2 },
    create: { openid, role: 2, invitationCode: 'SHOPOWNER1' },
  });
  const shop = await prisma.shop.create({
    data: {
      bakerId: u.id,
      name,
      cover: '',
      city: process.env.BOOTSTRAP_CITY || '',
      contactPhone,
      status: 1,
    },
  });
  console.log(`[bootstrap] 已建店主账号(id=${u.id}, openid=${openid}) + 主店 id=${shop.id}。`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
