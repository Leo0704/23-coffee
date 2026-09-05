import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Errors } from '../../common/utils/business';

@Injectable()
export class CategoryService {
  constructor(private prisma: PrismaService) {}

  private async getShop() {
    const shop = await (this.prisma as any).shop.findFirst({ where: { status: 1 } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    return shop;
  }

  // 分类树（管理端含停用，顾客端只看启用）
  async tree(includeInactive = false) {
    const shop = await this.getShop();
    const list = await (this.prisma as any).category.findMany({
      where: { shopId: shop.id, ...(includeInactive ? {} : { isActive: 1 }) },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    const parents = list.filter((c: any) => !c.parentId);
    return parents.map((p: any) => ({
      ...p,
      children: list.filter((c: any) => c.parentId === p.id),
    }));
  }

  async create(dto: { name: string; parentId?: number; sortOrder?: number; weekday?: number | null; sugarIce?: number; redeemable?: number; contactOnly?: number; preorder?: number; madeNow?: number }) {
    const shop = await this.getShop();
    const name = (dto.name || '').trim();
    if (!name) throw Errors.paramInvalid('分类名称不能为空');
    if (name.length > 20) throw Errors.paramInvalid('分类名称过长');
    if (dto.parentId) {
      const parent = await (this.prisma as any).category.findUnique({ where: { id: dto.parentId } });
      if (!parent || parent.parentId) throw Errors.paramInvalid('上级分类不存在（小分类下不能再挂小分类）');
    }
    const dup = await (this.prisma as any).category.findFirst({
      where: { shopId: shop.id, name, parentId: dto.parentId ?? null },
    });
    if (dup) throw Errors.paramInvalid('同级下已有同名分类');
    const maxSort = await (this.prisma as any).category.aggregate({
      where: { shopId: shop.id, parentId: dto.parentId ?? null },
      _max: { sortOrder: true },
    });
    // 星期只认店主显式选的，不从名字猜
    const weekday = dto.weekday === undefined ? null : dto.weekday;
    return (this.prisma as any).category.create({
      data: {
        shopId: shop.id,
        parentId: dto.parentId ?? null,
        name,
        weekday,
        sugarIce: dto.sugarIce ?? 0,
        redeemable: dto.redeemable ?? 0,
        contactOnly: dto.contactOnly ?? 0,
        preorder: dto.preorder ?? 0,
        madeNow: dto.madeNow ?? 0,
        sortOrder: dto.sortOrder ?? (maxSort._max.sortOrder || 0) + 1,
      },
    });
  }

  async update(id: number, dto: { name?: string; sortOrder?: number; isActive?: number; weekday?: number | null; sugarIce?: number; redeemable?: number; contactOnly?: number; preorder?: number; madeNow?: number }) {
    const data: any = {};
    const cat = await (this.prisma as any).category.findUnique({ where: { id } });
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw Errors.paramInvalid('分类名称不能为空');
      data.name = name;
    }
    // 显式设置/清空星期：0-6 为某天；null 为清除（变普通，不限星期）
    if (dto.weekday !== undefined) data.weekday = dto.weekday;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.sugarIce !== undefined) data.sugarIce = dto.sugarIce;
    if (dto.redeemable !== undefined) data.redeemable = dto.redeemable;
    if (dto.contactOnly !== undefined) data.contactOnly = dto.contactOnly;
    if (dto.preorder !== undefined) data.preorder = dto.preorder;
    if (dto.madeNow !== undefined) data.madeNow = dto.madeNow;
    await (this.prisma as any).category.update({ where: { id }, data });
    const needSyncProduct =
      dto.sugarIce !== undefined || dto.redeemable !== undefined ||
      dto.contactOnly !== undefined || dto.preorder !== undefined ||
      dto.madeNow !== undefined;
    if (needSyncProduct && cat) {
      const finalSugar = dto.sugarIce !== undefined ? dto.sugarIce : (cat.sugarIce ?? 0);
      const finalRedeem = dto.redeemable !== undefined ? dto.redeemable : (cat.redeemable ?? 0);
      const finalContact = dto.contactOnly !== undefined ? dto.contactOnly : (cat.contactOnly ?? 0);
      const finalMadeNow = dto.madeNow !== undefined ? dto.madeNow : (cat.madeNow ?? 0);
      const upd: any = { sugarIce: finalSugar, redeemable: finalRedeem, contactOnly: finalContact };
      if (dto.madeNow !== undefined && finalMadeNow === 1) upd.stock = null;
      await (this.prisma as any).product.updateMany({ where: { categoryId: id }, data: upd });
      if (dto.madeNow !== undefined && finalMadeNow !== 1) {
        await (this.prisma as any).product.updateMany({
          where: { categoryId: id, stock: null },
          data: { stock: 999, dailyQuota: 999 },
        });
        await (this.prisma as any).product.updateMany({
          where: { categoryId: id, dailyQuota: null },
          data: { dailyQuota: 999 },
        });
      }
    }
    return { ok: true };
  }

  async remove(id: number) {
    const cat = await (this.prisma as any).category.findUnique({ where: { id } });
    if (!cat) throw Errors.paramInvalid('分类不存在');
    const children = await (this.prisma as any).category.findMany({ where: { parentId: id }, select: { id: true } });
    const ids = [id, ...children.map((c: any) => c.id)];
    // 商品不删，只摘掉分类并清掉分类能力；库存件数不动。
    await (this.prisma as any).product.updateMany({
      where: { categoryId: { in: ids } },
      data: { categoryId: null, sugarIce: 0, redeemable: 0, contactOnly: 0 },
    });
    if (children.length) await (this.prisma as any).category.deleteMany({ where: { id: { in: children.map((c: any) => c.id) } } });
    await (this.prisma as any).category.delete({ where: { id } });
    return { ok: true };
  }

  // 商品可选的小分类映射（含其父分类名），供商品接口带出展示名
  async mapForProducts() {
    const list = await (this.prisma as any).category.findMany({ where: { isActive: 1 } });
    const byId = new Map<number, any>(list.map((c: any) => [c.id, c]));
    return list.map((c: any) => ({
      id: c.id,
      name: c.name,
      parentId: c.parentId,
      parentName: c.parentId ? byId.get(c.parentId)?.name : c.name,
    }));
  }
}
