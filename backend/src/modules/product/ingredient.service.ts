import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Errors } from '../../common/utils/business';

@Injectable()
export class IngredientService {
  constructor(private prisma: PrismaService) {}

  async list(shopId: number) {
    return (this.prisma as any).ingredient.findMany({ where: { shopId } });
  }

  async detail(shopId: number, id: number) {
    return (this.prisma as any).ingredient.findFirst({
      where: { id, shopId },
    });
  }

  private async assertBaker(userId: number, shopId: number) {
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: shopId } });
    if (!shop || shop.bakerId !== userId) throw Errors.noPermission();
  }

  async add(userId: number, shopId: number, dto: any) {
    await this.assertBaker(userId, shopId);
    return (this.prisma as any).ingredient.create({
      data: { shopId, name: dto.name, category: dto.category, brand: dto.brand, description: dto.description },
    });
  }

  async update(userId: number, shopId: number, id: number, dto: any) {
    await this.assertBaker(userId, shopId);
    return (this.prisma as any).ingredient.updateMany({ where: { id, shopId }, data: dto });
  }

  async del(userId: number, shopId: number, id: number) {
    await this.assertBaker(userId, shopId);
    await (this.prisma as any).ingredient.deleteMany({ where: { id, shopId } });
    return { ok: true };
  }
}