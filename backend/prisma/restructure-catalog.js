// 一次性结构迁移：把「整模蛋糕」从甜品挪到新大分类「蛋糕」，
// 甜品小分类改为 周一~周日（weekday 标记），并把甜品固定款挂到示例星期。
// 幂等：可重复执行（按名称找分类，按名称找商品）。
// 运行：docker compose run --rm --no-deps app node prisma/restructure-catalog.js

const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const WEEKDAYS = [
  { name: '周日', weekday: 0 },
  { name: '周一', weekday: 1 },
  { name: '周二', weekday: 2 },
  { name: '周三', weekday: 3 },
  { name: '周四', weekday: 4 },
  { name: '周五', weekday: 5 },
  { name: '周六', weekday: 6 },
];

// 甜品固定款：示例分布（可后台再挪）
const DESSERT_DAYS = [
  ['海盐焦糖奶油卷', '周一'],
  ['宇治抹茶红豆卷', '周二'],
  ['黄油可颂', '周三'],
  ['手工曲奇礼盒', '周四'],
];

async function main() {
  const shop = await prisma.shop.findFirst({ where: { status: 1 } });
  if (!shop) throw new Error('没有默认店铺');

  // 1) 找/建 大分类：甜品 / 蛋糕
  let dessert = await prisma.category.findFirst({ where: { shopId: shop.id, parentId: null, name: '甜品' } });
  if (!dessert) throw new Error('找不到甜品大分类');
  let cake = await prisma.category.findFirst({ where: { shopId: shop.id, parentId: null, name: '蛋糕' } });
  if (!cake) {
    cake = await prisma.category.create({ data: { shopId: shop.id, parentId: null, name: '蛋糕', weekday: null, sortOrder: 4 } });
    console.log('新建大分类：蛋糕 #' + cake.id);
  } else {
    console.log('已存在大分类：蛋糕 #' + cake.id);
  }

  // 2) 甜品下的旧小分类（经典蛋糕/生日蛋糕/手作甜点/现烤烘焙）里整模蛋糕挪去蛋糕；剩下固定甜品挪到星期
  const dessertChildren = await prisma.category.findMany({ where: { shopId: shop.id, parentId: dessert.id } });
  for (const child of dessertChildren) {
    const products = await prisma.product.findMany({ where: { shopId: shop.id, categoryId: child.id } });
    for (const p of products) {
      // 整模蛋糕 = stock 为空（按产能）+ 带尺寸规格 或 名字带 蛋糕/巴斯克/提拉米苏/戚风/慕斯/芝士
      const isWhole = p.stock === null || p.stock === undefined;
      const name = p.name || '';
      if (isWhole || /蛋糕|巴斯克|提拉米苏|戚风|慕斯/.test(name)) {
        await prisma.product.update({ where: { id: p.id }, data: { categoryId: cake.id } });
        console.log(`整模蛋糕 → 蛋糕：${p.name} (#${p.id})`);
      } else {
        // 甜品固定款：暂留，下面按示例星期挂
        console.log(`甜品固定款保留：#${p.id} ${p.name}`);
      }
    }
  }

  // 3) 把甜品旧小分类全部删除（已无商品引用；有商品会先被上面挪走）
  for (const child of dessertChildren) {
    const cnt = await prisma.product.count({ where: { categoryId: child.id } });
    if (cnt > 0) {
      console.log(`跳过删除 ${child.name}：仍有 ${cnt} 个商品`);
      continue;
    }
    await prisma.category.delete({ where: { id: child.id } });
    console.log('删除旧甜品小分类：' + child.name);
  }

  // 4) 甜品下新建 周一~周日 小分类
  const weekdayCat = new Map();
  for (const w of WEEKDAYS) {
    let c = await prisma.category.findFirst({ where: { shopId: shop.id, parentId: dessert.id, name: w.name } });
    if (!c) {
      c = await prisma.category.create({ data: { shopId: shop.id, parentId: dessert.id, name: w.name, weekday: w.weekday, sortOrder: w.weekday + 1 } });
    } else {
      await prisma.category.update({ where: { id: c.id }, data: { weekday: w.weekday } });
    }
    weekdayCat.set(w.name, c);
  }

  // 5) 示例甜品按天挂
  for (const [pname, dayName] of DESSERT_DAYS) {
    const p = await prisma.product.findFirst({ where: { shopId: shop.id, name: pname } });
    const cat = weekdayCat.get(dayName);
    if (p && cat && p.categoryId !== cat.id) {
      await prisma.product.update({ where: { id: p.id }, data: { categoryId: cat.id } });
      console.log(`示例：${pname} → ${dayName}`);
    }
  }

  console.log('完成。请在后台确认分类树，再在「产品管理」里微调甜品归属星期。');
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
