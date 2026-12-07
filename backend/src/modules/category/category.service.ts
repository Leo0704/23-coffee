import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError, ErrorCode } from '../../common';

/** 冰热选项只认 0/1/2，其余归 0（不分冰热）——脏值落库会让商品界面冒出无语的温度选项 */
const tempOptionOf = (v: unknown): number => (Number(v) === 1 || Number(v) === 2 ? Number(v) : 0);

@Injectable()
export class CategoryService {
  constructor(private prisma: PrismaService) {}

  private async getShop() {
    const shop = await this.prisma.shop.findFirst({ where: { status: 1 } });
    if (!shop) throw new BizError(ErrorCode.SHOP_OUT_OF_SERVICE);
    return shop;
  }

  // 分类树（管理端含停用，顾客端只看启用）
  async tree(includeInactive = false) {
    const shop = await this.getShop();
    const list = await this.prisma.category.findMany({
      where: { shopId: shop.id, ...(includeInactive ? {} : { isActive: 1 }) },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    const parents = list.filter((c: any) => !c.parentId);
    return parents.map((p: any) => ({
      ...p,
      children: list.filter((c: any) => c.parentId === p.id),
    }));
  }

  async create(dto: { name: string; parentId?: number; sortOrder?: number; weekday?: number | null; sugarIce?: number; tempOption?: number; contactOnly?: number; preorder?: number; madeNow?: number }) {
    const shop = await this.getShop();
    const name = (dto.name || '').trim();
    if (!name) throw new BizError(ErrorCode.VALIDATION_ERROR, '分类名称不能为空');
    if (name.length > 20) throw new BizError(ErrorCode.VALIDATION_ERROR, '分类名称过长');
    if (dto.parentId) {
      const parent = await this.prisma.category.findUnique({ where: { id: dto.parentId } });
      if (!parent || parent.parentId) throw new BizError(ErrorCode.VALIDATION_ERROR, '上级分类不存在（小分类下不能再挂小分类）');
    }
    const dup = await this.prisma.category.findFirst({
      where: { shopId: shop.id, name, parentId: dto.parentId ?? null },
    });
    if (dup) throw new BizError(ErrorCode.DUPLICATE_DATA, '同级下已有同名分类');
    const maxSort = await this.prisma.category.aggregate({
      where: { shopId: shop.id, parentId: dto.parentId ?? null },
      _max: { sortOrder: true },
    });
    // 星期只认店主显式选的，不从名字猜
    const weekday = dto.weekday === undefined ? null : dto.weekday;
    return this.prisma.category.create({
      data: {
        shopId: shop.id,
        parentId: dto.parentId ?? null,
        name,
        weekday,
        sugarIce: dto.sugarIce ?? 0,
        tempOption: tempOptionOf(dto.tempOption),
        contactOnly: dto.contactOnly ?? 0,
        preorder: dto.preorder ?? 0,
        madeNow: dto.madeNow ?? 0,
        sortOrder: dto.sortOrder ?? (maxSort._max.sortOrder || 0) + 1,
      },
    });
  }

  async update(id: number, dto: { name?: string; sortOrder?: number; isActive?: number; weekday?: number | null; sugarIce?: number; tempOption?: number; contactOnly?: number; preorder?: number; madeNow?: number }) {
    const data: any = {};
    const cat = await this.prisma.category.findUnique({ where: { id } });
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw new BizError(ErrorCode.VALIDATION_ERROR, '分类名称不能为空');
      data.name = name;
    }
    // 显式设置/清空星期：0-6 为某天；null 为清除（变普通，不限星期）
    if (dto.weekday !== undefined) data.weekday = dto.weekday;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.sugarIce !== undefined) data.sugarIce = dto.sugarIce;
    if (dto.tempOption !== undefined) data.tempOption = tempOptionOf(dto.tempOption);
    if (dto.contactOnly !== undefined) data.contactOnly = dto.contactOnly;
    if (dto.preorder !== undefined) data.preorder = dto.preorder;
    if (dto.madeNow !== undefined) data.madeNow = dto.madeNow;
    await this.prisma.category.update({ where: { id }, data });
    const needSyncProduct =
      dto.sugarIce !== undefined ||
      dto.tempOption !== undefined ||
      dto.contactOnly !== undefined || dto.preorder !== undefined ||
      dto.madeNow !== undefined;
    if (needSyncProduct && cat) {
      const finalSugar = dto.sugarIce !== undefined ? dto.sugarIce : (cat.sugarIce ?? 0);
      const finalTemp = dto.tempOption !== undefined ? tempOptionOf(dto.tempOption) : ((cat as any).tempOption ?? 0);
      const finalContact = dto.contactOnly !== undefined ? dto.contactOnly : (cat.contactOnly ?? 0);
      const finalMadeNow = dto.madeNow !== undefined ? dto.madeNow : (cat.madeNow ?? 0);
      const upd: any = { sugarIce: finalSugar, tempOption: finalTemp, contactOnly: finalContact };
      if (dto.madeNow !== undefined && finalMadeNow === 1) upd.stock = null;
      await this.prisma.product.updateMany({ where: { categoryId: id }, data: upd });
      if (dto.madeNow !== undefined && finalMadeNow !== 1) {
        await this.prisma.product.updateMany({
          where: { categoryId: id, stock: null },
          data: { stock: 999, dailyQuota: 999 },
        });
        await this.prisma.product.updateMany({
          where: { categoryId: id, dailyQuota: null },
          data: { dailyQuota: 999 },
        });
      }
    }
    return { ok: true };
  }

  async remove(id: number) {
    const cat = await this.prisma.category.findUnique({ where: { id } });
    if (!cat) throw new BizError(ErrorCode.CATEGORY_NOT_FOUND);
    const children = await this.prisma.category.findMany({ where: { parentId: id }, select: { id: true } });
    const ids = [id, ...children.map((c: any) => c.id)];
    // 已挂商品的分类不允许删（schema 注释：已挂商品的下分类不可删）：
    // 删除会把商品摘成无分类孤儿——前台不可见（categoryRel 为空），且现做/记库存商品的
    // stock 口径与分类能力脱节（stock=null 的现做商品与 stock.service 读分类 madeNow 分叉）。
    const used = await this.prisma.product.count({ where: { categoryId: { in: ids } } });
    if (used > 0) {
      throw new BizError(
        ErrorCode.CONFLICT,
        `该分类（含子分类）下还有 ${used} 个商品，请先把商品移到其它分类或删除后再删分类`
      );
    }
    // 竞态兜底：查后新挂的商品极少见，仍按旧逻辑摘除避免外键报错
    await this.prisma.product.updateMany({
      where: { categoryId: { in: ids } },
      data: { categoryId: null, sugarIce: 0, tempOption: 0, contactOnly: 0 },
    });
    if (children.length) await this.prisma.category.deleteMany({ where: { id: { in: children.map((c: any) => c.id) } } });
    await this.prisma.category.delete({ where: { id } });
    return { ok: true };
  }

  // 商品可选的小分类映射（含其父分类名），供商品接口带出展示名
  async mapForProducts() {
    const list = await this.prisma.category.findMany({ where: { isActive: 1 } });
    const byId = new Map<number, any>(list.map((c: any) => [c.id, c]));
    return list.map((c: any) => ({
      id: c.id,
      name: c.name,
      parentId: c.parentId,
      parentName: c.parentId ? byId.get(c.parentId)?.name : c.name,
    }));
  }
}
