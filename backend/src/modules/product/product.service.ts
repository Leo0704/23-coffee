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

  async search(q?: string, category?: number, shopId?: number) {
    const where: any = { isActive: 1 };
    if (category) where.category = category;
    if (shopId) where.shopId = shopId;
    if (q) where.name = { contains: q };
    return (this.prisma as any).product.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { salesCount: 'desc' }],
      take: 50,
    });
  }

  async detail(id: number) {
    const product = await (this.prisma as any).product.findUnique({
      where: { id },
      include: { productIngredients: { include: { ingredient: true } } },
    });
    if (!product) throw Errors.paramInvalid('商品不存在');
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: product.shopId } });
    const ingredients = (product.productIngredients || []).map((m: any) => ({
      id: m.ingredient.id,
      name: m.ingredient.name,
      brand: m.ingredient.brand,
      category: m.ingredient.category,
      qty: m.qty,
      unit: m.unit,
    }));
    return {
      ...product,
      productIngredients: undefined,
      ingredients,
      shop: shop ? { id: shop.id, name: shop.name, cover: shop.cover, fillingOptions: shop.fillingOptions } : null,
    };
  }

  async create(userId: number, dto: any) {
    await this.isOwnerOrAdmin(userId, dto.shopId);
    return (this.prisma as any).product.create({
      data: {
        shopId: dto.shopId,
        name: dto.name,
        category: dto.category,
        subtitle: dto.subtitle,
        description: dto.description,
        mainImages: dto.mainImages,
        basePrice: dto.basePrice,
        stock: dto.stock,
        onSaleAt: dto.onSaleAt ? new Date(dto.onSaleAt) : null,
        minBookHours: dto.minBookHours,
        specType: dto.specType,
        specConfig: dto.specConfig,
        calorieTotal: dto.calorieTotal,
        caloriePer100g: dto.caloriePer100g,
        weightGrams: dto.weightGrams,
        allergens: dto.allergens,
        customOptions: dto.customOptions,
        isGift: dto.isGift ?? 0,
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
    return (this.prisma as any).product.update({ where: { id }, data: dto });
  }

  // 整体替换商品的用料清单（先清空再写入）
  async setIngredients(userId: number, productId: number, items: { ingredientId: number; qty?: number; unit?: string }[]) {
    const p = await (this.prisma as any).product.findUnique({ where: { id: productId } });
    if (!p) throw Errors.paramInvalid('商品不存在');
    await this.isOwnerOrAdmin(userId, p.shopId);
    const list = items || [];
    if (list.length) {
      const ids = list.map((it) => it.ingredientId);
      const count = await (this.prisma as any).ingredient.count({ where: { id: { in: ids }, shopId: p.shopId } });
      if (count !== new Set(ids).size) throw Errors.paramInvalid('存在无效原料');
    }
    await (this.prisma as any).$transaction([
      (this.prisma as any).productIngredient.deleteMany({ where: { productId } }),
      ...(list.length
        ? [(this.prisma as any).productIngredient.createMany({
            data: list.map((it) => ({ productId, ingredientId: it.ingredientId, qty: it.qty ?? null, unit: it.unit ?? null })),
          })]
        : []),
    ]);
    return { ok: true };
  }
}