import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { BizError, ErrorCode } from '../../common';
import { MembershipService } from '../membership/membership.service';
import { MARKETING } from '../membership/membership.constants';
import { NotificationService } from '../notification/notification.service';

/** 活动位/通知可跳转的小程序页面白名单：防止后台误填外链或不存在的页面导致白屏 */
export const LINKABLE_PAGES = [
  '/pages/index/index',
  '/pages/shop/shop',
  '/pages/menu/menu',
  '/pages/product/product',
  '/pages/member/member',
  '/pages/member-intro/member-intro',
  '/pages/lottery/lottery',
  '/pages/order/list',
  '/pages/profile/profile',
];

export function isLinkablePath(link: string): boolean {
  const s = String(link || '').trim();
  if (!s) return true; // 空 = 只展示不跳转
  const path = s.split('?')[0];
  return LINKABLE_PAGES.includes(path) && !/\s/.test(s) && s.length <= 200;
}

export type Banner = { image: string; title?: string; subtitle?: string; link?: string; enabled?: number };

const EVENT_RE = /^[a-z][a-z0-9_]{1,47}$/;
const MAX_EVENTS_PER_BATCH = 30;
const MAX_PROPS_BYTES = 1024;

function maskNickname(n?: string | null): string {
  const s = String(n || '').trim();
  if (!s) return '你的好友';
  const chars = Array.from(s);
  if (chars.length === 1) return `${chars[0]}*`;
  return `${chars[0]}${'*'.repeat(Math.min(2, chars.length - 1))}`;
}

@Injectable()
export class MarketingService {
  private readonly logger = new Logger('Marketing');
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private membership: MembershipService,
    private notify: NotificationService,
  ) {}

  async getConfig() {
    let cfg = await this.prisma.marketingConfig.findUnique({ where: { id: 1 } });
    if (!cfg) cfg = await this.prisma.marketingConfig.create({ data: { id: 1 } });
    return { ...cfg, banners: Array.isArray(cfg.banners) ? cfg.banners : [], linkablePages: LINKABLE_PAGES };
  }

  async updateConfig(dto: any) {
    const data: any = {};
    if (dto.banners !== undefined) {
      if (!Array.isArray(dto.banners)) throw new BizError(ErrorCode.VALIDATION_ERROR, '活动位格式不对');
      if (dto.banners.length > MARKETING.MAX_BANNERS) {
        throw new BizError(ErrorCode.VALIDATION_ERROR, `活动位最多 ${MARKETING.MAX_BANNERS} 个`);
      }
      data.banners = dto.banners.map((b: any, i: number) => {
        const image = String(b?.image || '').trim();
        if (!image || image.length > 255) throw new BizError(ErrorCode.VALIDATION_ERROR, `第 ${i + 1} 个活动位缺少图片`);
        const title = String(b?.title || '').trim().slice(0, 20);
        const subtitle = String(b?.subtitle || '').trim().slice(0, 40);
        const link = String(b?.link || '').trim();
        if (!isLinkablePath(link)) {
          throw new BizError(ErrorCode.VALIDATION_ERROR, `第 ${i + 1} 个活动位的跳转页面不在可选范围内`);
        }
        return { image, title, subtitle, link, enabled: Number(b?.enabled) === 0 ? 0 : 1 };
      });
    }
    if (dto.newcomerLotteryMode !== undefined) {
      const m = Number(dto.newcomerLotteryMode);
      if (![0, 1, 2].includes(m)) throw new BizError(ErrorCode.VALIDATION_ERROR, '新人首单抽奖只能选 关闭/仅好友邀请/所有新人');
      data.newcomerLotteryMode = m;
    }
    if (dto.inviteeBonusCups !== undefined) {
      const n = Number(dto.inviteeBonusCups);
      if (!Number.isInteger(n) || n < 0 || n > MARKETING.MAX_INVITEE_BONUS_CUPS) {
        throw new BizError(ErrorCode.VALIDATION_ERROR, `被邀请人额外免费杯需为 0~${MARKETING.MAX_INVITEE_BONUS_CUPS} 的整数`);
      }
      data.inviteeBonusCups = n;
    }
    if (dto.shareTitle !== undefined) data.shareTitle = String(dto.shareTitle || '').trim().slice(0, 64) || null;
    if (dto.shareImage !== undefined) data.shareImage = String(dto.shareImage || '').trim().slice(0, 255) || null;
    if (dto.remindEnabled !== undefined) {
      const n = Number(dto.remindEnabled);
      if (![0, 1].includes(n)) throw new BizError(ErrorCode.VALIDATION_ERROR, '召回提醒开关只能为 0 或 1');
      data.remindEnabled = n;
    }
    if (dto.remindIdleDays !== undefined) {
      const n = Number(dto.remindIdleDays);
      if (!Number.isInteger(n) || n < 1 || n > 30) throw new BizError(ErrorCode.VALIDATION_ERROR, '提醒间隔需为 1~30 天');
      data.remindIdleDays = n;
    }
    await this.getConfig();
    await this.prisma.marketingConfig.update({ where: { id: 1 }, data });
    return { ok: true };
  }

  /** 首页公开数据：活动位 + 分享文案 + 钩子参数（个人权益走 /users/me/member） */
  async getHome() {
    const [cfg, member, lot] = await Promise.all([
      this.getConfig(),
      this.membership.getMemberConfig(),
      this.membership.getLotteryStatus(),
    ]);
    const banners = (cfg.banners as Banner[]).filter((b) => Number(b.enabled) !== 0 && b.image);
    return {
      banners,
      shareTitle: cfg.shareTitle || '',
      shareImage: cfg.shareImage || '',
      lotteryEnabled: !!lot.enabled && !!lot.playable,
      newcomerLotteryMode: lot.enabled ? cfg.newcomerLotteryMode : 0,
      inviteeBonusCups: cfg.inviteeBonusCups,
      memberThresholdCents: member.threshold,
      orderOffCents: member.off,
      freeCupCapCents: member.cupCap,
    };
  }

  /** 邀请落地页：只露打码昵称，不露头像/手机号 */
  async getInviter(code: string) {
    const c = String(code || '').trim();
    if (!c || c.length > 16) return { valid: false };
    const u = await this.prisma.user.findFirst({
      where: { invitationCode: c, deletedAt: null, status: 1 },
      select: { nickname: true },
    });
    if (!u) return { valid: false };
    const home = await this.getHome();
    return {
      valid: true,
      nickname: maskNickname(u.nickname),
      inviteeBonusCups: home.inviteeBonusCups,
      newcomerLottery: home.newcomerLotteryMode !== 0,
      memberThresholdCents: home.memberThresholdCents,
    };
  }

  /** 埋点批量写入：校验事件名、截断 props；失败只记日志（埋点永远不能影响业务） */
  async track(userId: number | null, anonId: string | null, events: any[]) {
    if (!Array.isArray(events) || !events.length) return { accepted: 0 };
    const rows: Prisma.TrackEventCreateManyInput[] = [];
    for (const e of events.slice(0, MAX_EVENTS_PER_BATCH)) {
      const event = String(e?.event || '');
      if (!EVENT_RE.test(event)) continue;
      let props: any = e?.props && typeof e.props === 'object' ? e.props : undefined;
      if (props && Buffer.byteLength(JSON.stringify(props)) > MAX_PROPS_BYTES) props = { truncated: 1 };
      const ts = Number(e?.ts);
      // 客户端时间只信最近 1 天内的（离线缓存补报），否则用服务器时间
      const createdAt = Number.isFinite(ts) && Math.abs(Date.now() - ts) < 86_400_000 ? new Date(ts) : new Date();
      rows.push({
        userId: userId ?? null,
        anonId: anonId ? String(anonId).slice(0, 40) : null,
        event,
        page: e?.page ? String(e.page).slice(0, 64) : null,
        props: props ?? Prisma.JsonNull,
        createdAt,
      });
    }
    if (!rows.length) return { accepted: 0 };
    try {
      await this.prisma.trackEvent.createMany({ data: rows });
    } catch (err: any) {
      this.logger.warn(`track insert failed: ${err?.message || err}`);
      return { accepted: 0 };
    }
    return { accepted: rows.length };
  }

  /**
   * 营销漏斗：前端埋点（PV/UV）+ 业务事实（以数据库为准，不依赖埋点）。
   * UV 口径：登录用户按 userId，未登录按设备 anonId。
   */
  async funnel(days: number) {
    const d = Math.min(90, Math.max(1, Math.floor(days) || 7));
    const since = new Date(Date.now() - d * 86_400_000);
    const eventRows = await this.prisma.$queryRaw<Array<{ event: string; pv: bigint; uv: bigint }>>`
      SELECT event,
             COUNT(*) AS pv,
             COUNT(DISTINCT COALESCE(CONCAT('u', user_id), CONCAT('a', anon_id))) AS uv
        FROM track_events
       WHERE created_at >= ${since}
       GROUP BY event
    `;
    const events: Record<string, { pv: number; uv: number }> = {};
    for (const r of eventRows) events[r.event] = { pv: Number(r.pv), uv: Number(r.uv) };

    const [newUsers, invitedUsers, newMembers, referralCups, inviteeCups, paidOrders, firstOrderRows, newcomerDraws, remindSent] =
      await Promise.all([
        this.prisma.user.count({ where: { createdAt: { gte: since }, role: 1, deletedAt: null } }),
        this.prisma.user.count({ where: { createdAt: { gte: since }, invitedBy: { not: null }, deletedAt: null } }),
        this.prisma.freeCup.count({ where: { source: 'first_cup', createdAt: { gte: since } } }),
        this.prisma.freeCup.count({ where: { source: 'referral', createdAt: { gte: since } } }),
        this.prisma.freeCup.count({ where: { source: 'invitee_bonus', createdAt: { gte: since } } }),
        this.prisma.order.count({ where: { payTime: { gte: since }, deletedAt: null } }),
        this.prisma.$queryRaw<Array<{ n: bigint }>>`
          SELECT COUNT(*) AS n FROM (
            SELECT user_id, MIN(pay_time) AS first_pay
              FROM orders
             WHERE pay_time IS NOT NULL AND deleted_at IS NULL
             GROUP BY user_id
          ) t WHERE t.first_pay >= ${since}
        `,
        this.prisma.$queryRaw<Array<{ n: bigint }>>`
          SELECT COUNT(*) AS n
            FROM lottery_draw_logs l
            JOIN users u ON u.id = l.user_id
           WHERE l.created_at >= ${since} AND u.member_level = 0
        `,
        this.prisma.notification.count({ where: { createdAt: { gte: since }, type: 4, title: { startsWith: '你还有' } } }),
      ]);
    return {
      days: d,
      since,
      events,
      facts: {
        newUsers,
        invitedUsers,
        newMembers,
        referralRewards: referralCups,
        inviteeRewards: inviteeCups,
        paidOrders,
        firstOrders: Number(firstOrderRows[0]?.n ?? 0),
        newcomerDraws: Number(newcomerDraws[0]?.n ?? 0),
        remindSent,
      },
    };
  }

  /**
   * 召回：每天 11:30 给「手里有未用免费杯/抽奖券、且 N 天没下单」的顾客发一次提醒。
   * 站内信必发；订阅消息需配置 WX_TPL_BENEFIT_REMIND 且顾客授权过，否则静默跳过。
   * 频控：同一顾客 N 天内最多提醒一次（users.benefit_remind_at）。
   */
  @Cron('30 11 * * *', { timeZone: 'Asia/Shanghai' })
  async remindUnusedBenefits() {
    try {
      if (!(await this.redis.raw.set('job:benefit-remind', '1', 'EX', 3000, 'NX'))) return;
    } catch {
      return; // 拿不到锁宁可不发，避免多实例重复打扰顾客
    }
    try {
      const n = await this.runBenefitRemind();
      if (n) this.logger.log(`benefit remind sent to ${n} users`);
    } catch (e: any) {
      this.logger.error(`benefit remind failed: ${e?.message || e}`);
    }
  }

  async runBenefitRemind(now = new Date(), limit = 200): Promise<number> {
    const cfg = await this.getConfig();
    if (Number(cfg.remindEnabled) !== 1) return 0;
    const idle = Math.min(30, Math.max(1, Number(cfg.remindIdleDays) || 3));
    const cutoff = new Date(now.getTime() - idle * 86_400_000);
    const rows = await this.prisma.$queryRaw<Array<{ id: number }>>`
      SELECT u.id
        FROM users u
       WHERE u.status = 1 AND u.deleted_at IS NULL AND u.role = 1
         AND (u.benefit_remind_at IS NULL OR u.benefit_remind_at < ${cutoff})
         AND (
           EXISTS (SELECT 1 FROM free_cups f WHERE f.user_id = u.id AND f.status = 1)
           OR EXISTS (SELECT 1 FROM lottery_tickets t WHERE t.user_id = u.id AND t.status = 1)
         )
         AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id AND o.created_at >= ${cutoff})
       LIMIT ${limit}
    `;
    let sent = 0;
    for (const r of rows) {
      const userId = Number(r.id);
      // 先占频控位（条件更新），并发/重跑都不会对同一人发两次
      const claim = await this.prisma.user.updateMany({
        where: { id: userId, OR: [{ benefitRemindAt: null }, { benefitRemindAt: { lt: cutoff } }] },
        data: { benefitRemindAt: now },
      });
      if (claim.count !== 1) continue;
      const [cups, tickets] = await Promise.all([
        this.prisma.freeCup.count({ where: { userId, status: 1 } }),
        this.prisma.lotteryTicket.count({ where: { userId, status: 1 } }),
      ]);
      if (!cups && !tickets) continue;
      const parts: string[] = [];
      if (cups) parts.push(`${cups} 杯免费`);
      if (tickets) parts.push(`${tickets} 次抽奖`);
      const title = `你还有 ${parts.join('、')}没用`;
      const content = cups
        ? '免费杯下单时勾选就能用，来一杯吧～'
        : '抽奖必有奖，红包直接进余额，最高免单。';
      const link = cups ? '/pages/shop/shop' : '/pages/lottery/lottery';
      try {
        await this.notify.push(userId, 4, title, content, link);
        await this.notify.sendBenefitRemind(userId, parts.join('、'), content, link);
        sent += 1;
      } catch (e: any) {
        this.logger.warn(`benefit remind user ${userId}: ${e?.message || e}`);
      }
    }
    return sent;
  }
}
