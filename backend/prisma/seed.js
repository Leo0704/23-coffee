// 23COFFEE小程序种子数据
// 三大品类：咖啡 / 甜品 / 无咖啡饮品
// - 商品（products）主图 1 张 + 多角度 1 张，路径走 /uploads/products/{id}-{angle}.jpg
// 重跑会清空并重新写入；店铺/店主不会被覆盖

const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

// =============== 工具：商品图 ===============
const img = (id, angle) => `/uploads/products/p${String(id).padStart(2, '0')}-${angle}.jpg`;

// =============== 24 个商品 ===============
// category: 1咖啡 2甜品 3无咖啡饮品；subCat: 二级分类（编码=大类*10+序号）
// 规格 specConfig: 数组 [{name, priceCents}]，priceCents 单位"分"
const PRODUCTS = [
  // ========== 咖啡（category=1，subCat: 11意式经典 12手冲单品 13冷萃冰滴 14创意特调） ==========
  { slug: 'p01', name: '经典美式', category: 1, subCat: 11, priceCents: 1800, subtitle: '☕ 中杯 · 醇香', tags: ['经典', '中杯', '提神'], stock: 100, minBookHours: 2, allergens: [], customOptions: { allow_reference_images: false } },
  { slug: 'p02', name: '丝滑拿铁', category: 1, subCat: 11, priceCents: 2200, subtitle: '☕ 中杯 · 奶咖', tags: ['经典', '奶咖', '拉花'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p03', name: '生椰拿铁', category: 1, subCat: 11, priceCents: 2400, subtitle: '☕ 中杯 · 椰香', tags: ['网红', '椰香', '清爽'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p04', name: '燕麦拿铁', category: 1, subCat: 11, priceCents: 2500, subtitle: '☕ 中杯 · 植物基', tags: ['植物基', '素咖', '燕麦'], stock: 100, minBookHours: 2, allergens: [], customOptions: { allow_reference_images: false } },
  { slug: 'p05', name: '比利时摩卡', category: 1, subCat: 11, priceCents: 2600, subtitle: '☕ 中杯 · 巧克力', tags: ['巧克力', '浓郁', '特调'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p06', name: '焦糖玛奇朵', category: 1, subCat: 11, priceCents: 2600, subtitle: '☕ 中杯 · 焦糖', tags: ['焦糖', '香甜', '特调'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p07', name: '耶加雪菲手冲', category: 1, subCat: 12, priceCents: 3200, subtitle: '☕ 手冲 · 花果香', tags: ['手冲', '埃塞俄比亚', '花果香'], stock: 100, minBookHours: 2, allergens: [], customOptions: { allow_reference_images: false } },
  { slug: 'p08', name: '曼特宁手冲', category: 1, subCat: 12, priceCents: 3000, subtitle: '☕ 手冲 · 醇厚', tags: ['手冲', '印尼', '低酸'], stock: 100, minBookHours: 2, allergens: [], customOptions: { allow_reference_images: false } },
  { slug: 'p09', name: '冷萃冰咖啡', category: 1, subCat: 13, priceCents: 2800, subtitle: '☕ 冷萃 · 12小时', tags: ['冷萃', '低酸', '夏日'], stock: 100, minBookHours: 2, allergens: [], customOptions: { allow_reference_images: false } },
  { slug: 'p10', name: '桂花酒酿拿铁', category: 1, subCat: 14, priceCents: 2600, subtitle: '☕ 秋季限定 · 9-11 月', tags: ['秋季', '限定', '桂花', '酒酿'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p11', name: '草莓白桃拿铁', category: 1, subCat: 14, priceCents: 2600, subtitle: '☕ 春季限定 · 3-5 月', tags: ['春季', '限定', '草莓', '白桃'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false } },

  // ========== 甜品（category=2，subCat: 21经典蛋糕 22生日蛋糕 23手作甜点 24现烤烘焙；蛋糕类支持选尺寸） ==========
  { slug: 'p12', name: '巴斯克焦香芝士', category: 2, subCat: 21, priceCents: 3200, subtitle: '🍰 6寸 · 6人份', tags: ['芝士', '6寸', '焦香'], stock: null, minBookHours: 12, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },
  { slug: 'p13', name: '经典意式提拉米苏', category: 2, subCat: 21, priceCents: 3200, subtitle: '🍰 6寸 · 6人份', tags: ['意式', '6寸', '提拉米苏'], stock: null, minBookHours: 12, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },
  { slug: 'p14', name: '柠檬凝乳戚风', category: 2, subCat: 21, priceCents: 2600, subtitle: '🍰 8寸 · 10人份', tags: ['清新', '8寸', '柠檬', '戚风'], stock: null, minBookHours: 12, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },
  { slug: 'p15', name: '草莓鲜奶油蛋糕', category: 2, subCat: 22, priceCents: 30000, subtitle: '🍰 8寸 · 10人份', tags: ['生日', '8寸', '草莓'], stock: null, minBookHours: 24, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },
  { slug: 'p16', name: '复古花艺生日蛋糕', category: 2, subCat: 22, priceCents: 38000, subtitle: '🍰 8寸 · 12人份', tags: ['生日', '8寸', '复古', '裱花'], stock: null, minBookHours: 24, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },
  { slug: 'p17', name: '海盐焦糖奶油卷', category: 2, subCat: 23, priceCents: 2600, subtitle: '🍰 1卷 · 2人份', tags: ['海盐', '焦糖', '卷'], stock: 50, minBookHours: 6, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p18', name: '宇治抹茶红豆卷', category: 2, subCat: 23, priceCents: 2800, subtitle: '🍰 1卷 · 2人份', tags: ['日式', '抹茶', '红豆'], stock: 50, minBookHours: 6, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p19', name: '黄油可颂', category: 2, subCat: 24, priceCents: 1500, subtitle: '🍰 1只 · 现烤', tags: ['现烤', '酥皮', '黄油'], stock: 50, minBookHours: 2, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p20', name: '手工曲奇礼盒', category: 2, subCat: 24, priceCents: 3800, subtitle: '🍰 12枚 · 分享装', tags: ['礼盒', '分享', '曲奇'], stock: 50, minBookHours: 2, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: false } },

  // ========== 无咖啡饮品（category=3，subCat: 31奶茶鲜奶 32果茶气泡 33可可牛奶；给不喝咖啡的客人） ==========
  { slug: 'p21', name: '黑糖珍珠鲜奶', category: 3, subCat: 31, priceCents: 2200, subtitle: '🥛 中杯 · 无咖啡因', tags: ['珍珠', '鲜奶', '无咖啡因'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p22', name: '宇治抹茶拿铁', category: 3, subCat: 31, priceCents: 2600, subtitle: '🍵 中杯 · 无咖啡', tags: ['抹茶', '日式', '无咖啡'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false }, images: [img(22, 'main')] },
  { slug: 'p23', name: '冰摇柠檬红茶', category: 3, subCat: 32, priceCents: 2000, subtitle: '🍋 大杯 · 手摇', tags: ['柠檬', '冰摇', '清爽'], stock: 100, minBookHours: 2, allergens: [], customOptions: { allow_reference_images: false }, images: [img(23, 'main')] },
  { slug: 'p24', name: '比利时热可可', category: 3, subCat: 33, priceCents: 2600, subtitle: '🍫 中杯 · 70%黑巧', tags: ['可可', '浓郁', '暖饮'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false }, images: [img(24, 'main')] },
];

// =============== 尺寸档位（蛋糕类才有）===============
// 让顾客能在商品页自己挑尺寸；价格按当前尺寸推算，店主之后可在后台微调
const SIZE_LADDER = [
  { name: '6寸', desc: '约 6 人份', m: 1.0 },
  { name: '8寸', desc: '约 10 人份', m: 1.35 },
  { name: '10寸', desc: '约 15 人份', m: 1.85 },
  { name: '12寸', desc: '约 20 人份', m: 2.4 },
];
const TIER_LADDER = [
  { name: '双层', desc: '约 30 人份', m: 1.0 },
  { name: '三层', desc: '约 50 人份', m: 1.6 },
];

// 根据副标题里的原始尺寸，生成一组尺寸选项；咖啡等无尺寸返回 null
function buildSizeSpec(subCat, subtitle, basePrice) {
  // 只有整模蛋糕（21经典蛋糕 / 22生日蛋糕）才需要尺寸档位
  if (subCat !== 21 && subCat !== 22) return null;
  const isTier = /双层|三层/.test(subtitle || '');
  const ladder = isTier ? TIER_LADDER : SIZE_LADDER;
  const curName = isTier ? '双层' : ((subtitle || '').match(/(\d+)寸/)?.[0] || '6寸');
  const curM = (ladder.find((s) => s.name === curName) || ladder[0]).m;
  const perUnit = basePrice / curM; // 让当前尺寸的价格正好等于 basePrice
  return ladder.map((s) => ({
    name: s.name,
    desc: s.desc,
    price: Math.round((perUnit * s.m) / 1000) * 1000, // 圆到 10 元整
  }));
}

async function main() {
  const shop = await prisma.shop.findFirst({ where: { status: 1 } });
  if (!shop) {
    console.log('没有默认店铺，请先启动过一次 app 容器或手动创建店铺');
    return;
  }
  console.log('使用店铺 #' + shop.id + ' ' + shop.name);

  // 1. 清空旧数据（按依赖顺序：先订单相关子表，再 order，再 product）
  await prisma.orderItem.deleteMany({ where: { order: { shopId: shop.id } } });
  await prisma.orderStatusLog.deleteMany({ where: { order: { shopId: shop.id } } });
  await prisma.orderProgress.deleteMany({ where: { order: { shopId: shop.id } } });
  await prisma.paymentTransaction.deleteMany({ where: { order: { shopId: shop.id } } });
  await prisma.orderRefund.deleteMany({ where: { order: { shopId: shop.id } } });
  const oDel = await prisma.order.deleteMany({ where: { shopId: shop.id } });
  const pDel = await prisma.product.deleteMany({ where: { shopId: shop.id } });
  console.log(`清空旧订单 ${oDel.count} 条，旧商品 ${pDel.count} 条`);

  // 2. 写入商品
  let productId = 0;
  for (let i = 0; i < PRODUCTS.length; i++) {
    const p = PRODUCTS[i];
    const num = i + 1; // 1-24
    const mainImages = [img(num, 'main'), img(num, 'side')];
    const sizeSpec = buildSizeSpec(p.subCat, p.subtitle, p.priceCents);
    const created = await prisma.product.create({
      data: {
        shopId: shop.id,
        name: p.name,
        category: p.category,
        subCategory: p.subCat,
        subtitle: p.subtitle,
        mainImages: p.images || mainImages,
        basePrice: p.priceCents,
        stock: p.stock,
        minBookHours: p.minBookHours,
        specType: sizeSpec ? 2 : 1,
        specConfig: sizeSpec,
        allergens: p.allergens,
        customOptions: p.customOptions,
        isGift: 0,
        isActive: 1,
        sortOrder: num,
        salesCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    productId = created.id;
  }
  console.log(`已写入 ${PRODUCTS.length} 个商品（productId 1-${PRODUCTS.length}）`);

  // 4. 同步店铺 totalOrders
  const orderCount = await prisma.order.count({ where: { shopId: shop.id } });
  await prisma.shop.update({
    where: { id: shop.id },
    data: {
      totalOrders: orderCount,
    },
  });
  console.log(`店铺统计：${orderCount} 单`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });