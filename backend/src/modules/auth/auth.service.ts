import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { signToken } from '../../common/utils/jwt';
import { genInvitationCode } from '../../common/utils/id';
import { code2Session } from '../../common/utils/wx';
import { aesEncrypt, hashPhone } from '../../common/utils/crypto';
import { Errors } from '../../common/utils/business';
import { MemberService } from '../member/member.service';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private member: MemberService,
  ) {}

  async wxLogin(code: string, invitationCode?: string) {
    if (!code) throw Errors.paramInvalid();
    const session = await code2Session(code);
    const { openid, unionid } = session;
    let user = await (this.prisma as any).user.findUnique({ where: { openid } });
    let isNewUser = false;
    if (!user) {
      isNewUser = true;
      user = await (this.prisma as any).user.create({
        data: {
          openid,
          unionid,
          role: 1,
          invitationCode: genInvitationCode(),
          status: 1,
        },
      });
      await this.member.onRegister(user.id, invitationCode);
      user = await (this.prisma as any).user.findUnique({ where: { id: user.id } });
    } else if (user.deletedAt) {
      // 该 openid 的号因“换微信合并”被软删，数据已并入主号(mergedIntoId)。
      // 旧微信再回来 → 直接登回主号（资产都在），绝不重建新号制造“分身/循环合并”。
      if (user.mergedIntoId) {
        const master = await (this.prisma as any).user.findUnique({ where: { id: user.mergedIntoId } });
        if (master && !master.deletedAt) {
          // 补充 unionid 关联后，以主号身份登录
          await (this.prisma as any).user.update({
            where: { id: master.id },
            data: { unionid: unionid || master.unionid || null, lastLoginAt: new Date() },
          });
          const token = signToken({ uid: master.id, openid: master.openid, role: master.role });
          await this.redis.set(`session:${master.id}`, token, 60 * 60 * 24 * 30);
          return {
            token,
            isNewUser: false,
            userInfo: {
              userId: master.id,
              nickname: master.nickname,
              avatar: master.avatar,
              role: master.role,
              needPhone: !master.phoneEncrypted,
              points: master.points ?? 0,
              invitationCode: master.invitationCode,
            },
          };
        }
      }
      // 无主号可回（异常数据）：按新用户重建兜底
      isNewUser = true;
      user = await (this.prisma as any).user.create({
        data: {
          openid,
          unionid,
          role: 1,
          invitationCode: genInvitationCode(),
          status: 1,
        },
      });
      await this.member.onRegister(user.id, invitationCode);
      user = await (this.prisma as any).user.findUnique({ where: { id: user.id } });
    } else if (unionid && !user.unionid) {
      user = await (this.prisma as any).user.update({ where: { id: user.id }, data: { unionid } });
    }
    // 注册礼兜底补发：首登发放失败（无注册礼流水）的老号/新号，每次登录尝试补发（onRegister 幂等，成功即不再触发）
    try {
      await this.member.onRegister(user.id);
    } catch (e: any) {
      // 不发阻断登录；下次登录再试
    }
    await (this.prisma as any).user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });
    const token = signToken({ uid: user.id, openid: user.openid, role: user.role });
    await this.redis.set(`session:${user.id}`, token, 60 * 60 * 24 * 30);
    return {
      token,
      isNewUser,
      userInfo: {
        userId: user.id,
        nickname: user.nickname,
        avatar: user.avatar,
        role: user.role,
        needPhone: !user.phoneEncrypted,
        points: user.points ?? 0,
        invitationCode: user.invitationCode,
      },
    };
  }

  /** 本地/开发调试登录。双闸：NODE_ENV=production 一律拒绝（防把开发 .env 整个复制上服务器后
   *  `ENABLE_DEV_LOGIN` 误开形成匿名后门）；非生产时还须显式开 ENABLE_DEV_LOGIN=1。 */
  async devLogin() {
    // 第一道闸：代码级硬拦截生产。不要把判断只压在 env 内容上——生产 .env 若从开发机整份复制，
    // ENABLE_DEV_LOGIN 会跟着过来，只有 NODE_ENV 这道代码闸拦得住。
    if (process.env.NODE_ENV === 'production') {
      throw Errors.noPermission();
    }
    if (!process.env.ENABLE_DEV_LOGIN || String(process.env.ENABLE_DEV_LOGIN) !== '1') {
      throw Errors.noPermission();
    }
    const DEV_PHONE = process.env.DEV_LOGIN_PHONE || '13800000000';
    const phoneHash = hashPhone(DEV_PHONE);
    let user = await (this.prisma as any).user.findFirst({
      where: { phoneHash, deletedAt: null, role: 1 },
    });
    if (!user) {
      user = await (this.prisma as any).user.create({
        data: {
          openid: `devlogin_${Date.now()}`,
          role: 1,
          nickname: '调试用户',
          invitationCode: genInvitationCode(),
          status: 1,
          phoneEncrypted: aesEncrypt(DEV_PHONE),
          phoneHash,
          phoneTail: DEV_PHONE.slice(-4),
        },
      });
      try {
        await this.member.onRegister(user.id);
      } catch {}
    }
    const token = signToken({ uid: user.id, openid: user.openid, role: user.role });
    await this.redis.set(`session:${user.id}`, token, 60 * 60 * 24 * 30);
    return {
      token,
      isNewUser: false,
      userInfo: {
        userId: user.id,
        nickname: user.nickname,
        avatar: user.avatar,
        role: user.role,
        needPhone: !user.phoneEncrypted,
        points: user.points ?? 0,
        invitationCode: user.invitationCode,
      },
    };
  }

  async logout(userId: number, scope?: string) {
    // 按凭证来源删对应会话：后台凭证只退后台，不会误删店主的小程序登录
    const key = scope === 'admin' ? `session:admin:${userId}` : `session:${userId}`;
    await this.redis.del(key);
    return { ok: true };
  }
}