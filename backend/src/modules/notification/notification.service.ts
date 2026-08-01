import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';

@Injectable()
export class NotificationService {
  constructor(private prisma: PrismaService) {}

  async list(userId: number, page: number, pageSize: number) {
    page = Math.max(1, page);
    pageSize = Math.min(Math.max(1, pageSize), 100);
    const [list, total] = await Promise.all([
      (this.prisma as any).notification.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      (this.prisma as any).notification.count({ where: { userId } }),
    ]);
    return { list, total, page, pageSize, hasMore: page * pageSize < total };
  }

  async unreadCount(userId: number) {
    const count = await (this.prisma as any).notification.count({ where: { userId, isRead: 0 } });
    return { count };
  }

  async read(userId: number, id: number) {
    await (this.prisma as any).notification.updateMany({ where: { id, userId }, data: { isRead: 1 } });
    return { ok: true };
  }

  async readAll(userId: number) {
    await (this.prisma as any).notification.updateMany({ where: { userId, isRead: 0 }, data: { isRead: 1 } });
    return { ok: true };
  }

  async push(userId: number, type: number, title: string, content: string, link?: string, relatedId?: number) {
    await (this.prisma as any).notification.create({
      data: { userId, type, title, content, link: link ?? null, relatedId: relatedId ?? null },
    });
  }
}