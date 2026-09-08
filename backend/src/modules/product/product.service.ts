import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Errors, isAdmin } from '../../common/utils/business';

@Injectable()
export class ProductService {
  constructor(private prisma: PrismaService) {}

  private async isOwnerOrAdmin(userId: number, shopId: number) {
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: shopId } });
    if (!shop) throw Errors.noPermission();
    if (shop.bakerId === userId) return true;
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId } });
    return isAdmin(user);
  }

  async search(q?: string, _category?: number, shopId?: number) {
    const where: any = { isActive: 1 };
    if (shopId) where.shopId = shopId;
    if (q) where.name = { contains: q };
    return (this.prisma as any).product.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { salesCount: 'desc' }],
      take: 50,
      include: { categoryRel: { select: { id: true, name: true, parentId: true, preorder: true } } },
    });
  }

  // 管理端：含下架，不截条数
  async adminList(shopId: number) {
    return (this.prisma as any).product.findMany({
      where: { shopId },
      orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
      include: { categoryRel: { select: { id: true, name: true, parentId: true, weekday: true, preorder: true } } },
    });
  }

  async detail(id: number) {
    const product = await (this.prisma as any).product.findUnique({
      where: { id },
      include: { categoryRel: { select: { id: true, name: true, parentId: true, preorder: true, weekday: true } } },
    });
    if (!product) throw Errors.paramInvalid('商品不存在');
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: product.shopId } });
    if (product.categoryRel?.parentId) {
      const parent = await (this.prisma as any).category.findUnique({
        where: { id: product.categoryRel.parentId },
        select: { name: true },
      });
      product.categoryRel.parentName = parent?.name || null;
    } else if (product.categoryRel) {
      product.categoryRel.parentName = product.categoryRel.name;
    }
    return {
      ...product,
      drink: product.sugarIce === 1 ? 1 : 0,
      preorder: product.categoryRel?.preorder === 1 ? 1 : 0,
      weekday: product.categoryRel?.weekday ?? null,
      shop: shop
        ? {
            id: shop.id,
            name: shop.name,
            pickupStart: shop.pickupStart,
            pickupEnd: shop.pickupEnd,
            cutoffTime: shop.cutoffTime,
            contactPhone: shop.contactPhone,
            wechat: shop.wechat,
            // TIME 列读出是 1970 基准 Date；直接给 HH:mm，避免前端解析时区出错
            _open: shop.pickupStart ? shop.pickupStart.toISOString().slice(11, 16) : null,
            _close: shop.pickupEnd ? shop.pickupEnd.toISOString().slice(11, 16) : null,
          }
        : null,
    };
  }

  async create(userId: number, dto: any) {
    await this.isOwnerOrAdmin(userId, dto.shopId);
    if (dto.categoryId) await this.assertCategory(dto.shopId, dto.categoryId);
    // 能力继承：商品挂在小分类下，糖度/积分/仅联系 自动继承该分类配置。店主只在分类上配。
    const cat = dto.categoryId
      ? await (this.prisma as any).category.findUnique({ where: { id: dto.categoryId } })
      : null;
    const sugarIce = cat?.sugarIce ?? 0;
    const redeemable = cat?.redeemable ?? 0;
    const contactOnly = cat?.contactOnly ?? 0;
    const madeNow = cat?.madeNow ?? 0;
    const stock = madeNow === 1
      ? null
      : dto.stock === undefined
        ? 999
        : dto.stock;
    return (this.prisma as any).product.create({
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
        redeemable,
        contactOnly,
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
    const p = await (this.prisma as any).product.findUnique({ where: { id } });
    if (!p) throw Errors.paramInvalid('商品不存在');
    await this.isOwnerOrAdmin(userId, p.shopId);
    const next = p.isActive ? 0 : 1;
    const r = await (this.prisma as any).product.updateMany({
      where: { id, isActive: p.isActive ? 1 : 0 },
      data: { isActive: next },
    });
    if (r.count !== 1) throw Errors.paramInvalid('商品状态已变化，请重试');
    return { ok: true };
  }

  async update(userId: number, id: number, dto: any) {
    const p = await (this.prisma as any).product.findUnique({ where: { id } });
    if (!p) throw Errors.noPermission();
    await this.isOwnerOrAdmin(userId, p.shopId);
    if (dto.categoryId) await this.assertCategory(p.shopId, dto.categoryId);
    // 能力跟随分类：编辑商品时，糖度/积分/仅联系 从所属小分类重新继承（防绕过/防旧值覆盖）。
    // 库存：编辑商品不再接受 stock（库存归「库存管理」页维护），除非显式传 stock 保留原值。
    const finalCategoryId = dto.categoryId ?? p.categoryId;
    const cat = finalCategoryId
      ? await (this.prisma as any).category.findUnique({ where: { id: finalCategoryId } })
      : null;
    const sugarIce = cat?.sugarIce ?? 0;
    const redeemable = cat?.redeemable ?? 0;
    const contactOnly = cat?.contactOnly ?? 0;
    const data: any = {
      ...dto,
      sugarIce,
      redeemable,
      contactOnly,
      categoryId: finalCategoryId ?? null,
    };
    if (cat?.madeNow === 1) data.stock = null;
    else if (dto.stock === undefined) data.stock = p.stock == null ? 999 : p.stock;
    return (this.prisma as any).product.update({ where: { id }, data });
  }

  // 分类归属校验：必须存在且为小分类
  private async assertCategory(shopId: number, categoryId: number) {
    const c = await (this.prisma as any).category.findUnique({ where: { id: categoryId } });
    if (!c || c.shopId !== shopId || !c.parentId) throw Errors.paramInvalid('商品分类无效（必须选择小分类）');
  }
}
