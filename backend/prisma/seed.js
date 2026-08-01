// 私房烘焙小程序种子数据
// 三大品类：造型蛋糕 / 口味蛋糕 / 应季饮品
// - 作品（works）至少 3 张多角度图
// - 商品（products）主图 1 张 + 多角度 1 张，路径走 /uploads/products/{id}-{angle}.jpg
// 重跑会清空并重新写入；店铺/店主不会被覆盖

const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

// =============== 工具：商品图 ===============
const img = (id, angle) => `/uploads/products/p${String(id).padStart(2, '0')}-${angle}.jpg`;

// =============== 21 个商品 ===============
// category: 1蛋糕 2甜点 3面包 4节日款 5福袋
// 规格 specConfig: 数组 [{name, priceCents}]，priceCents 单位"分"
const PRODUCTS = [
  // ========== 造型蛋糕（category=1, sub=造型） ==========
  { slug: 'p01', name: '复古花艺裱花', category: 1, sub: '造型', priceCents: 38000, subtitle: '🎂 8寸 · 12人份', tags: ['生日', '8寸', '复古', '裱花'], stock: null, minBookHours: 24, onSaleAt: null, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },
  { slug: 'p02', name: '恐龙乐园翻糖', category: 1, sub: '造型', priceCents: 42000, subtitle: '🎂 6寸 · 8人份', tags: ['生日', '6寸', '翻糖', '儿童'], stock: null, minBookHours: 24, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },
  { slug: 'p03', name: '白月光婚礼双层', category: 4, sub: '造型', priceCents: 88000, subtitle: '🎂 双层 · 30人份', tags: ['婚礼', '双层', '鲜花'], stock: null, minBookHours: 72, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },
  { slug: 'p04', name: '圣诞雪景小屋', category: 4, sub: '造型', priceCents: 56000, subtitle: '🎂 10寸 · 20人份', tags: ['节日', '10寸', '圣诞'], stock: null, minBookHours: 48, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },
  { slug: 'p05', name: '独角兽彩虹梦', category: 1, sub: '造型', priceCents: 32000, subtitle: '🎂 6寸 · 8人份', tags: ['生日', '6寸', '独角兽', '彩虹'], stock: null, minBookHours: 24, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },
  { slug: 'p06', name: '黑玫瑰镜面淋面', category: 1, sub: '造型', priceCents: 36000, subtitle: '🎂 6寸 · 6人份', tags: ['生日', '6寸', '镜面', '酷黑'], stock: null, minBookHours: 24, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },
  { slug: 'p07', name: '麻将主题生日', category: 1, sub: '造型', priceCents: 45000, subtitle: '🎂 8寸 · 12人份', tags: ['生日', '8寸', '国潮'], stock: null, minBookHours: 24, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },
  { slug: 'p08', name: '中国龙立体翻糖', category: 4, sub: '造型', priceCents: 78000, subtitle: '🎂 10寸 · 15人份', tags: ['节日', '10寸', '中国风', '龙'], stock: null, minBookHours: 72, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: true } },

  // ========== 口味蛋糕（category=1, sub=口味） ==========
  { slug: 'p09', name: '经典意式提拉米苏', category: 1, sub: '口味', priceCents: 26000, subtitle: '🍰 6寸 · 6人份', tags: ['意式', '6寸', '提拉米苏', '经典'], stock: null, minBookHours: 12, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p10', name: '巴斯克焦香芝士', category: 1, sub: '口味', priceCents: 24000, subtitle: '🍰 6寸 · 6人份', tags: ['芝士', '6寸', '焦香'], stock: null, minBookHours: 12, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p11', name: '当季草莓鲜奶油', category: 1, sub: '口味', priceCents: 30000, subtitle: '🍰 8寸 · 10人份', tags: ['时令', '8寸', '草莓'], stock: null, minBookHours: 12, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p12', name: '宇治抹茶红豆', category: 1, sub: '口味', priceCents: 28000, subtitle: '🍰 6寸 · 6人份', tags: ['日式', '6寸', '抹茶', '红豆'], stock: null, minBookHours: 12, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p13', name: '脏脏巧克力', category: 1, sub: '口味', priceCents: 28000, subtitle: '🍰 6寸 · 6人份', tags: ['巧克力', '6寸', '浓郁'], stock: null, minBookHours: 12, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p14', name: '柠檬凝乳戚风', category: 1, sub: '口味', priceCents: 22000, subtitle: '🍰 8寸 · 10人份', tags: ['清新', '8寸', '柠檬', '戚风'], stock: null, minBookHours: 12, allergens: ['鸡蛋', '牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p15', name: '焦糖海盐杏仁', category: 1, sub: '口味', priceCents: 32000, subtitle: '🍰 6寸 · 6人份', tags: ['甜咸', '6寸', '焦糖', '杏仁'], stock: null, minBookHours: 12, allergens: ['鸡蛋', '牛奶', '坚果'], customOptions: { allow_reference_images: false } },

  // ========== 应季饮品（category=5, sub=饮品福袋） ==========
  { slug: 'p16', name: '春季樱花拿铁', category: 5, sub: '饮品', priceCents: 2800, subtitle: '🥤 春季限定 · 3-4 月', tags: ['春季', '限定', '樱花', '拿铁'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p17', name: '夏日芒果冰沙', category: 5, sub: '饮品', priceCents: 2600, subtitle: '🥤 夏季限定 · 6-8 月', tags: ['夏季', '限定', '芒果', '冰沙'], stock: 100, minBookHours: 2, allergens: [], customOptions: { allow_reference_images: false } },
  { slug: 'p18', name: '秋季桂花乌龙', category: 5, sub: '饮品', priceCents: 2400, subtitle: '🥤 秋季限定 · 9-11 月', tags: ['秋季', '限定', '桂花', '乌龙'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p19', name: '冬季肉桂苹果', category: 5, sub: '饮品', priceCents: 2600, subtitle: '🥤 冬季限定 · 12-2 月', tags: ['冬季', '限定', '肉桂', '苹果'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false } },
  { slug: 'p20', name: '杨枝甘露', category: 2, sub: '饮品', priceCents: 2200, subtitle: '🥤 全年常驻', tags: ['港式', '常驻', '芒果'], stock: 100, minBookHours: 2, allergens: [], customOptions: { allow_reference_images: false } },
  { slug: 'p21', name: '芋泥啵啵奶茶', category: 2, sub: '饮品', priceCents: 2200, subtitle: '🥤 全年常驻', tags: ['常驻', '芋泥', '奶茶'], stock: 100, minBookHours: 2, allergens: ['牛奶'], customOptions: { allow_reference_images: false } },
];

// =============== 21 个作品（works）===============
const WORKS = [
  // 造型
  { title: '复古花艺裱花', subtitle: '🎂 8寸 · 12人份', tags: ['生日', '8寸', '复古', '裱花'], priceCents: 38000, workDate: '2024-09-15', productId: 1, story: '用豆沙奶油霜手工裱出复古玫瑰，搭配翻糖叶子和珍珠糖珠，适合妈妈们的下午茶。' },
  { title: '恐龙乐园翻糖', subtitle: '🎂 6寸 · 8人份', tags: ['生日', '6寸', '翻糖', '儿童'], priceCents: 42000, workDate: '2024-08-20', productId: 2, story: '立体翻糖三角龙趴在火山场景里，每一个鳞片都是手工压制，孩子舍不得切。' },
  { title: '白月光婚礼双层', subtitle: '🎂 双层 · 30人份', tags: ['婚礼', '双层', '鲜花'], priceCents: 88000, workDate: '2024-10-08', productId: 3, story: '下层鲜奶玫瑰，上层翻糖蕾丝，顶部新鲜绣球花做主花，可提前一晚冷链送到。' },
  { title: '圣诞雪景小屋', subtitle: '🎂 10寸 · 20人份', tags: ['节日', '10寸', '圣诞'], priceCents: 56000, workDate: '2024-12-22', productId: 4, story: '姜饼屋、圣诞树、雪人糖霜画全在蛋糕上，每年 11 月开始接预订。' },
  { title: '独角兽彩虹梦', subtitle: '🎂 6寸 · 8人份', tags: ['生日', '6寸', '独角兽', '彩虹'], priceCents: 32000, workDate: '2024-07-10', productId: 5, story: '云朵棉花糖底座，彩虹翻糖条从顶部倾泻，少女心爆棚。' },
  { title: '黑玫瑰镜面淋面', subtitle: '🎂 6寸 · 6人份', tags: ['生日', '6寸', '镜面'], priceCents: 36000, workDate: '2024-11-03', productId: 6, story: '黑巧克力镜面淋面 + 食用金箔 + 3 朵可食用玫瑰，男生收到也很喜欢。' },
  { title: '麻将主题生日', subtitle: '🎂 8寸 · 12人份', tags: ['生日', '8寸', '国潮'], priceCents: 45000, workDate: '2024-09-28', productId: 7, story: '翻糖麻将牌堆在牌桌上，糊了！送给爱打麻将的闺蜜/老爸/老板。' },
  { title: '中国龙立体翻糖', subtitle: '🎂 10寸 · 15人份', tags: ['节日', '10寸', '中国风', '龙'], priceCents: 78000, workDate: '2024-02-10', productId: 8, story: '立体翻糖盘龙缠绕在双层蛋糕上，鳞片一片片手工压制，过年压轴款。' },
  // 口味
  { title: '经典意式提拉米苏', subtitle: '🍰 6寸 · 6人份', tags: ['意式', '6寸', '提拉米苏'], priceCents: 26000, workDate: '2024-09-05', productId: 9, story: '马斯卡彭 + 浓缩咖啡 + 手指饼干，48 小时冷链熟成，可可粉现撒。' },
  { title: '巴斯克焦香芝士', subtitle: '🍰 6寸 · 6人份', tags: ['芝士', '6寸', '焦香'], priceCents: 24000, workDate: '2024-08-18', productId: 10, story: '高温快烤出焦黑虎皮纹，中心半流心，冷藏后是雪糕口感。' },
  { title: '当季草莓鲜奶油', subtitle: '🍰 8寸 · 10人份', tags: ['时令', '8寸', '草莓'], priceCents: 30000, workDate: '2024-12-05', productId: 11, story: '当季丹东 99 草莓，安佳动物奶油现打现抹，没有植物奶油。' },
  { title: '宇治抹茶红豆', subtitle: '🍰 6寸 · 6人份', tags: ['日式', '6寸', '抹茶', '红豆'], priceCents: 28000, workDate: '2024-07-22', productId: 12, story: '丸久小山园抹茶粉，蜜渍北海道红豆，抹茶奶油和红豆层层夹心。' },
  { title: '脏脏巧克力', subtitle: '🍰 6寸 · 6人份', tags: ['巧克力', '6寸', '浓郁'], priceCents: 28000, workDate: '2024-10-15', productId: 13, story: '法芙娜 70% 黑巧甘纳许淋面，巧克力戚风 + 巧克力奶油 + 巧克力脆珠。' },
  { title: '柠檬凝乳戚风', subtitle: '🍰 8寸 · 10人份', tags: ['清新', '8寸', '柠檬'], priceCents: 22000, workDate: '2024-06-30', productId: 14, story: '现熬柠檬凝乳，柠檬皮屑增香，怕腻的朋友首选。' },
  { title: '焦糖海盐杏仁', subtitle: '🍰 6寸 · 6人份', tags: ['甜咸', '6寸', '焦糖'], priceCents: 32000, workDate: '2024-11-18', productId: 15, story: '自熬焦糖 + 法国盐之花 + 烤杏仁片，甜中带咸是它的标志。' },
  // 饮品
  { title: '春季樱花拿铁', subtitle: '🥤 春季限定 · 3-4 月', tags: ['春季', '限定', '樱花'], priceCents: 2800, workDate: '2024-03-20', productId: 16, story: '腌渍樱花花瓣 + 樱花粉拿铁，杯口一片盐渍樱花，限定两个月。' },
  { title: '夏日芒果冰沙', subtitle: '🥤 夏季限定 · 6-8 月', tags: ['夏季', '限定', '芒果'], priceCents: 2600, workDate: '2024-07-15', productId: 17, story: '当季台农芒果果肉 + 椰浆 + 冰沙，杯壁挂芒果泥。' },
  { title: '秋季桂花乌龙', subtitle: '🥤 秋季限定 · 9-11 月', tags: ['秋季', '限定', '桂花'], priceCents: 2400, workDate: '2024-10-12', productId: 18, story: '福建乌龙茶底 + 鲜牛乳 + 现撒金桂，秋天第一杯就它。' },
  { title: '冬季肉桂苹果', subtitle: '🥤 冬季限定 · 12-2 月', tags: ['冬季', '限定', '肉桂'], priceCents: 2600, workDate: '2024-12-25', productId: 19, story: '现煮苹果肉桂糖浆 + 鲜牛乳 + 一撮肉桂粉，暖手暖心。' },
  { title: '杨枝甘露', subtitle: '🥤 全年常驻', tags: ['港式', '常驻', '芒果'], priceCents: 2200, workDate: '2024-09-01', productId: 20, story: '芒果泥 + 西米 + 西柚粒 + 椰浆，港式甜品的奶茶版。' },
  { title: '芋泥啵啵奶茶', subtitle: '🥤 全年常驻', tags: ['常驻', '芋泥', '奶茶'], priceCents: 2200, workDate: '2024-08-08', productId: 21, story: '手捣荔浦芋泥挂壁，底下藏 Q 弹芋圆，热饮/冷饮都好喝。' },
];

// =============== 尺寸档位（造型/口味蛋糕才有）===============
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

// 根据副标题里的原始尺寸，生成一组尺寸选项；饮品等无尺寸返回 null
function buildSizeSpec(sub, subtitle, basePrice) {
  if (sub !== '造型' && sub !== '口味') return null;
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

  // 1. 清空旧数据（按依赖顺序：先订单相关子表，再 order，再 work/product）
  await prisma.orderItem.deleteMany({ where: { order: { shopId: shop.id } } });
  await prisma.orderStatusLog.deleteMany({ where: { order: { shopId: shop.id } } });
  await prisma.orderProgress.deleteMany({ where: { order: { shopId: shop.id } } });
  await prisma.paymentTransaction.deleteMany({ where: { order: { shopId: shop.id } } });
  await prisma.orderRefund.deleteMany({ where: { order: { shopId: shop.id } } });
  await prisma.review.deleteMany({ where: { shopId: shop.id } });
  const oDel = await prisma.order.deleteMany({ where: { shopId: shop.id } });
  const wDel = await prisma.work.deleteMany({ where: { shopId: shop.id } });
  const pDel = await prisma.product.deleteMany({ where: { shopId: shop.id } });
  console.log(`清空旧订单 ${oDel.count} 条，旧作品 ${wDel.count} 条，旧商品 ${pDel.count} 条`);

  // 2. 写入 21 个商品（按顺序，方便 productId 与作品关联）
  let productId = 0;
  for (let i = 0; i < PRODUCTS.length; i++) {
    const p = PRODUCTS[i];
    const num = i + 1; // 1-21
    const mainImages = [img(num, 'main'), img(num, 'side')];
    const sizeSpec = buildSizeSpec(p.sub, p.subtitle, p.priceCents);
    const created = await prisma.product.create({
      data: {
        shopId: shop.id,
        name: p.name,
        category: p.category,
        subtitle: p.subtitle,
        mainImages,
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
  console.log(`已写入 21 个商品（productId 1-21）`);

  // 3. 写入 21 个作品，productId 关联到对应商品
  for (let i = 0; i < WORKS.length; i++) {
    const w = WORKS[i];
    const num = i + 1; // 1-21
    // 复用商品图作为作品图
    const images = [img(num, 'main'), img(num, 'side')];
    const cover = img(num, 'main');
    await prisma.work.create({
      data: {
        shopId: shop.id,
        title: w.title,
        subtitle: w.subtitle,
        cover,
        images,
        story: w.story,
        tags: w.tags,
        workDate: w.workDate ? new Date(w.workDate) : null,
        priceCents: w.priceCents,
        productId: w.productId, // 关联到商品
        sortOrder: num,
        isActive: 1,
      },
    });
  }
  console.log(`已写入 21 个作品（关联 productId 1-21）`);

  // 4. 同步店铺 totalOrders / avgRating
  const orderCount = await prisma.order.count({ where: { shopId: shop.id } });
  const reviewAgg = await prisma.review.aggregate({
    where: { shopId: shop.id },
    _avg: { rating: true },
    _count: { _all: true },
  });
  await prisma.shop.update({
    where: { id: shop.id },
    data: {
      totalOrders: orderCount,
      avgRating: reviewAgg._avg.rating || 0,
    },
  });
  console.log(`店铺统计：${orderCount} 单，平均评分 ${reviewAgg._avg.rating || 0}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
