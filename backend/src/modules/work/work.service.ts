import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Errors, isAdmin } from '../../common/utils/business';

@Injectable()
export class WorkService {
  constructor(private prisma: PrismaService) {}

  private async isOwnerOrAdmin(userId: number, shopId: number) {
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: shopId } });
    if (!shop) throw Errors.noPermission();
    if (shop.bakerId === userId) return true;
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId } });
    // 非店主非管理员直接拒绝，防止调用方忽略返回值导致越权放行
    if (!isAdmin(user)) throw Errors.noPermission();
    return true;
  }

  async list(shopId: number, all = false) {
    return (this.prisma as any).work.findMany({
      where: all ? { shopId } : { shopId, isActive: 1 },
      orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
    });
  }

  async detail(id: number) {
    const work = await (this.prisma as any).work.findUnique({ where: { id } });
    if (!work || work.isActive !== 1) throw Errors.paramInvalid('作品不存在');
    return work;
  }

  async create(userId: number, shopId: number, dto: any) {
    await this.isOwnerOrAdmin(userId, shopId);
    return (this.prisma as any).work.create({
      data: {
        shopId,
        title: dto.title,
        subtitle: dto.subtitle,
        cover: dto.cover,
        images: dto.images,
        story: dto.story,
        tags: dto.tags,
        workDate: dto.workDate ? new Date(dto.workDate) : null,
        priceCents: dto.priceCents,
        productId: dto.productId,
        sortOrder: dto.sortOrder ?? 0,
        isActive: dto.isActive ?? 1,
      },
    });
  }

  async update(userId: number, id: number, dto: any) {
    const work = await (this.prisma as any).work.findUnique({ where: { id } });
    if (!work) throw Errors.noPermission();
    await this.isOwnerOrAdmin(userId, work.shopId);
    return (this.prisma as any).work.update({
      where: { id },
      data: {
        ...dto,
        workDate: dto.workDate !== undefined ? (dto.workDate ? new Date(dto.workDate) : null) : undefined,
      },
    });
  }

  async remove(userId: number, id: number) {
    const work = await (this.prisma as any).work.findUnique({ where: { id } });
    if (!work) throw Errors.noPermission();
    await this.isOwnerOrAdmin(userId, work.shopId);
    await (this.prisma as any).work.update({ where: { id }, data: { isActive: 0 } });
    return { ok: true };
  }
}
