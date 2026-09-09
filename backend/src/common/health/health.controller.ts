import { Controller, Get, ServiceUnavailableException, Logger } from '@nestjs/common';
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
  private readonly logger = new Logger('Health');
  constructor(private redis: RedisService, private prisma: PrismaService) {}

  @Public()
  @Get()
  async check() {
    try {
      await this.redis.raw.ping();
      await this.prisma.$queryRaw`SELECT 1`;
    } catch (e: any) {
      // 详情只进日志：未认证探活不能回传 e.message（泄漏 DB/Redis 主机拓扑）
      this.logger?.error?.(`health check failed: ${e?.message || e}`);
      throw new ServiceUnavailableException({ ok: false });
    }
    return { ok: true, ts: Date.now() };
  }
}
