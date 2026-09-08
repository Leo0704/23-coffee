import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';
import { PrismaService } from '../prisma/prisma.service';
import { Public } from '../decorators/public.decorator';

/**
 * 真实探活端点：nginx /health 与 docker healthcheck 都打这里。
 * Redis / MySQL 任一不可用即抛 503，避免「后端失联探活依旧通过」的假阳性。
 * 路径经全局前缀为 /api/v1/health。
 */
@Controller('health')
export class HealthController {
  constructor(private redis: RedisService, private prisma: PrismaService) {}

  @Public()
  @Get()
  async check() {
    try {
      await this.redis.raw.ping();
      await this.prisma.$queryRaw`SELECT 1`;
    } catch (e: any) {
      throw new ServiceUnavailableException({
        ok: false,
        reason: e?.message || 'dependency down',
      });
    }
    return { ok: true, ts: Date.now() };
  }
}
