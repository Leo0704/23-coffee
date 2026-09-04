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

  // 「周一」…「周日」→ 0..6；其它返回 null
  private weekdayOfName(name: string): number | null {
    const map: Record<string, number> = { 周日: 0, 周一: 1, 周二: 2, 周三: 3, 周四: 4, 周五: 5, 周六: 6 };
    return name in map ? map[name] : null;
  }

  async create(dto: { name: string; parentId?: number; sortOrder?: number }) {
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
    return (this.prisma as any).category.create({
      data: {
        shopId: shop.id,
        parentId: dto.parentId ?? null,
        name,
        weekday: dto.parentId ? this.weekdayOfName(name) : null,
        sortOrder: dto.sortOrder ?? (maxSort._max.sortOrder || 0) + 1,
      },
    });
  }

  async update(id: number, dto: { name?: string; sortOrder?: number; isActive?: number; card?: any }) {
    const data: any = {};
    const cat = await (this.prisma as any).category.findUnique({ where: { id } });
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw Errors.paramInvalid('分类名称不能为空');
      data.name = name;
      // 名字改成周X时自动带上星期标记（仅小分类）
      if (cat?.parentId) data.weekday = this.weekdayOfName(name);
    }
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.card !== undefined) data.card = dto.card;
    await (this.prisma as any).category.update({ where: { id }, data });
    return { ok: true };
  }

  async remove(id: number) {
    const hasChildren = await (this.prisma as any).category.count({ where: { parentId: id } });
    if (hasChildren > 0) throw Errors.paramInvalid('请先删掉该分类下的小分类');
    const productCount = await (this.prisma as any).product.count({ where: { categoryId: id } });
    if (productCount > 0) throw Errors.paramInvalid(`该分类下还有 ${productCount} 个商品，先把商品移到别的分类`);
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
