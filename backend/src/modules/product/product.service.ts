import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';

/** 冰热：0=不分 1=只有冰 2=冰热都有 3=只有热；其余脏值归 fallback */
function tempOptionOf(v: unknown, fallback = 0): number {
  const n = Number(v);
  return [0, 1, 2, 3].includes(n) ? n : fallback;
}

@Injectable()
export class ProductService {
  constructor(private prisma: PrismaService) {}

  // ========================================
  // 私有方法
  // ========================================

  private async isOwnerOrAdmin(userId: number, shopId: number) {
    const shop = await this.prisma.shop.findUnique({ where: { id: shopId } });
    if (!shop) throw new BizError(ErrorCode.PERMISSION_DENIED);
    if (shop.bakerId === userId) return true;
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    return this.isAdmin(user);
  }

  // ========================================
  // 公共接口
  // ========================================

  // 管理端：含下架，不截条数
  async adminList(shopId: number) {
    const list = await this.prisma.product.findMany({
      where: { shopId },
      orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
      include: { categoryRel: { select: { id: true, name: true, parentId: true, weekday: true, preorder: true, madeNow: true, sugarIce: true, isActive: true } } },
    });
    // 补父分类名/父分类状态：管理列表要能看出「小分类还在，但大分类已停用」
    // （顾客端整个大分类没有入口，商品列表却显示「在售」会误导店主）
    const cats = await this.prisma.category.findMany({
      where: { shopId },
      select: { id: true, name: true, isActive: true },
    });
    const byId = new Map(cats.map((c: any) => [c.id, c]));
    return list.map((p: any) => {
      if (!p.categoryRel) return p;
      const parent = p.categoryRel.parentId ? byId.get(p.categoryRel.parentId) : null;
      return {
        ...p,
        categoryRel: {
          ...p.categoryRel,
          parentName: p.categoryRel.parentId ? (parent?.name || null) : p.categoryRel.name,
          parentActive: p.categoryRel.parentId ? Number(parent?.isActive ?? 1) : Number(p.categoryRel.isActive),
        },
      };
    });
  }

  async detail(id: number) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: { categoryRel: { select: { id: true, name: true, parentId: true, preorder: true, weekday: true } } },
    });
    if (!product) throw new BizError(ErrorCode.PRODUCT_NOT_FOUND);
    const shop = await this.prisma.shop.findUnique({ where: { id: product.shopId } });
    // 大分类名展示：挂小分类时查其父分类名；无父分类则以自身作为大类名
    const rel = product.categoryRel ? { ...product.categoryRel, parentName: null as string | null } : null;
    if (rel?.parentId) {
      const parent = await this.prisma.category.findUnique({
        where: { id: rel.parentId },
        select: { name: true },
      });
      rel.parentName = parent?.name || null;
    } else if (rel) {
      rel.parentName = rel.name;
    }
    return {
      ...product,
      categoryRel: rel,
      drink: product.sugarIce === 1 ? 1 : 0,
      // 冰热能力：0=不分 1=只有冰 2=冰热都有（前端据此渲染冰/热选择）
      tempOption: Number((product as any).tempOption) || 0,
      preorder: product.categoryRel?.preorder === 1 ? 1 : 0,
      weekday: product.categoryRel?.weekday ?? null,
      shop: shop
        ? {
            id: shop.id,
            name: shop.name,
            pickupStart: shop.pickupStart,
            pickupEnd: shop.pickupEnd,
            contactPhone: shop.contactPhone,
            wechat: shop.wechat,
            // 饮品选项的全店配置：杯型加价 + 两种豆子的名字/加价（前端据此渲染选择器）
            largeCupExtra: Number((shop as any).largeCupExtra) || 0,
            bean1Name: (shop as any).bean1Name || '',
            bean1Extra: Number((shop as any).bean1Extra) || 0,
            bean2Name: (shop as any).bean2Name || '',
            bean2Extra: Number((shop as any).bean2Extra) || 0,
            // TIME 列读出是 1970 基准 Date；直接给 HH:mm，避免前端解析时区出错
            _open: shop.pickupStart ? shop.pickupStart.toISOString().slice(11, 16) : null,
            _close: shop.pickupEnd ? shop.pickupEnd.toISOString().slice(11, 16) : null,
          }
        : null,
    };
  }

  async create(userId: number, dto: any) {
    await this.isOwnerOrAdmin(userId, dto.shopId);
    this.assertSpecConfigPrices(dto.specConfig);
    if (dto.categoryId) await this.assertCategory(dto.shopId, dto.categoryId);
    // 能力继承：商品挂在小分类下，糖度/仅联系 自动继承该分类配置。店主只在分类上配。
    const cat = dto.categoryId
      ? await this.prisma.category.findUnique({ where: { id: dto.categoryId } })
      : null;
    const sugarIce = cat?.sugarIce ?? 0;
    const contactOnly = cat?.contactOnly ?? 0;
    const madeNow = cat?.madeNow ?? 0;
    // 冰热/杯型/豆子是「商品级」选项：同一分类里可以有的只冰、有的只热。
    // 只有饮品（分类开了糖度）才谈这三项；甜品一律 0，免得顾客看到无意义的选择。
    const isDrink = sugarIce === 1;
    const tempOption = isDrink ? tempOptionOf(dto.tempOption, 2) : 0; // 默认冰热都有，店主可改
    const cupSize = isDrink ? (Number(dto.cupSize) === 1 ? 1 : 0) : 0;
    const beanOption = isDrink && Number(dto.beanOption) === 1 ? 1 : 0;
    const stock = madeNow === 1
      ? null
      : dto.stock === undefined
        ? 999
        : dto.stock;
    return this.prisma.product.create({
      data: {
        shopId: dto.shopId,
        name: dto.name,
        categoryId: dto.categoryId ?? null,
        description: dto.description,
        mainImages: dto.mainImages,
        basePrice: dto.basePrice,
        stock,
        dailyQuota: madeNow === 1 ? null : stock,
        specType: dto.specType,
        specConfig: dto.specConfig,
        sugarIce,
        tempOption,
        cupSize,
        beanOption,
        contactOnly,
        freeCupEligible: Number(dto.freeCupEligible) === 1 ? 1 : 0,
        isActive: 1,
        sortOrder: dto.sortOrder ?? 0,
        salesCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
  }

  // 上架/下架：条件更新（仅当当前状态与读到的一致时才写入），并发点击不会互相覆盖
  async toggleActive(userId: number, id: number) {
    const p = await this.prisma.product.findUnique({ where: { id } });
    if (!p) throw new BizError(ErrorCode.PRODUCT_NOT_FOUND);
    await this.isOwnerOrAdmin(userId, p.shopId);
    const next = p.isActive ? 0 : 1;
    const r = await this.prisma.product.updateMany({
      where: { id, isActive: p.isActive ? 1 : 0 },
      data: { isActive: next },
    });
    if (r.count !== 1) throw new BizError(ErrorCode.DATABASE_CONSTRAINT);
    return { ok: true };
  }

  // 删除商品：只允许删「从未产生订单」的。
  // 有历史订单的绝不能删——order_items.product_id 是硬外键，且订单详情/统计/对账都靠它回溯，
  // 这种情况请用「下架」（前台不显示，历史订单完整）。
  // 其余关联必须跟着商品一起清，否则会留下指向已删商品的悬空行（尤其积分兑换项，顾客一点就报错）。
  async remove(userId: number, id: number) {
    const p = await this.prisma.product.findUnique({ where: { id } });
    if (!p) throw new BizError(ErrorCode.PRODUCT_NOT_FOUND);
    await this.isOwnerOrAdmin(userId, p.shopId);
    const ordered = await this.prisma.orderItem.count({ where: { productId: id } });
    if (ordered > 0) {
      throw new BizError(
        ErrorCode.CONFLICT,
        `${p.name} 有 ${ordered} 条历史订单，删了订单记录会断，不能删除。请改用「下架」`
      );
    }
    await this.prisma.$transaction([
      this.prisma.productMaterial.deleteMany({ where: { productId: id } }),
      this.prisma.stockLog.deleteMany({ where: { productId: id } }),
      this.prisma.product.delete({ where: { id } }),
    ]);
    return { ok: true };
  }

  async update(userId: number, id: number, dto: any) {
    const p = await this.prisma.product.findUnique({ where: { id } });
    if (!p) throw new BizError(ErrorCode.PRODUCT_NOT_FOUND);
    await this.isOwnerOrAdmin(userId, p.shopId);
    this.assertSpecConfigPrices(dto.specConfig);
    if (dto.categoryId) await this.assertCategory(p.shopId, dto.categoryId);
    // 能力跟随分类：编辑商品时，糖度/仅联系 从所属小分类重新继承（防绕过/防旧值覆盖）。
    // 库存：编辑商品不再接受 stock（库存归「库存管理」页维护），除非显式传 stock 保留原值。
    const finalCategoryId = dto.categoryId ?? p.categoryId;
    const cat = finalCategoryId
      ? await this.prisma.category.findUnique({ where: { id: finalCategoryId } })
      : null;
    // 原分类的 madeNow：商品从「现做」改到「记库存」时要补每日定额，
    // 否则 dailyQuota 仍是 null，开门补库存任务会永远跳过它。
    const prevCat = p.categoryId && Number(p.categoryId) !== Number(finalCategoryId)
      ? await this.prisma.category.findUnique({ where: { id: p.categoryId }, select: { madeNow: true } })
      : cat;
    const sugarIce = cat?.sugarIce ?? 0;
    const contactOnly = cat?.contactOnly ?? 0;
    const isDrink = sugarIce === 1;
    const data: any = {
      ...dto,
      sugarIce,
      contactOnly,
      categoryId: finalCategoryId ?? null,
      // 商品级选项：dto 没传就保留原值（防止老后台一保存就把冰热/杯型/豆子刷掉）
      tempOption: isDrink ? tempOptionOf(dto.tempOption, Number((p as any).tempOption) || 0) : 0,
      cupSize: isDrink
        ? (dto.cupSize === undefined ? (Number((p as any).cupSize) || 0) : Number(dto.cupSize) === 1 ? 1 : 0)
        : 0,
      beanOption: isDrink
        ? (dto.beanOption === undefined ? (Number((p as any).beanOption) || 0) : Number(dto.beanOption) === 1 ? 1 : 0)
        : 0,
    };
    // 统一杯型的商品不再用「自己配规格」：不清掉的话菜单会同时出现杯型和旧规格两套尺寸
    if (data.cupSize === 1) {
      data.specType = 1;
      data.specConfig = null;
    }
    // 「会员可免一杯」标签：只接受 0/1，避免前端传字符串/布尔值直接落库
    if (dto.freeCupEligible !== undefined) data.freeCupEligible = Number(dto.freeCupEligible) === 1 ? 1 : 0;
    if (cat?.madeNow === 1) {
      data.stock = null;
      data.dailyQuota = null;
    } else {
      if (dto.stock === undefined) data.stock = p.stock == null ? 999 : p.stock;
      // 从现做切到记库存，或历史数据没有定额：补上每日定额，让开门补库存能接管。
      if (p.dailyQuota == null || Number(prevCat?.madeNow) === 1) {
        data.dailyQuota = data.stock ?? 999;
      }
    }
    return this.prisma.product.update({ where: { id }, data });
  }

  // 规格价格校验：specConfig 是 any JSON，里面的 price 会在下单时原样参与算价（calcUnitPrice）。
  // 录入负价/浮点会让该规格以 0 元甚至负额冲抵整单——DTO 层管不到，写入时统一拦（≥0 的整数分）。
  private assertSpecConfigPrices(specConfig: any) {
    if (specConfig === undefined || specConfig === null) return;
    if (!Array.isArray(specConfig)) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '规格配置格式不对（应为数组）');
    }
    for (const s of specConfig) {
      const price = s?.price;
      if (price === undefined || price === null) continue;
      if (!Number.isInteger(price) || price < 0) {
        throw new BizError(ErrorCode.VALIDATION_ERROR, `规格「${s?.name || ''}」的价格必须是非负整数（单位：分）`);
      }
    }
  }

  // 分类归属校验：必须存在且为小分类
  private async assertCategory(shopId: number, categoryId: number) {
    const c = await this.prisma.category.findUnique({ where: { id: categoryId } });
    if (!c || c.shopId !== shopId || !c.parentId) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '商品分类无效（必须选择小分类）');
    }
  }

  /**
   * 判断当前用户是否为管理员。
   * 自用单管理员模式：仅 role === 2 为管理员。
   */
  private isAdmin(u: any): boolean {
    return !!u && u.role === 2;
  }
}
