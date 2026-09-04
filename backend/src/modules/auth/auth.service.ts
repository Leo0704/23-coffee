import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { signToken } from '../../common/utils/jwt';
import { genInvitationCode } from '../../common/utils/id';
import { code2Session } from '../../common/utils/wx';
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
    } else if (unionid && !user.unionid) {
      user = await (this.prisma as any).user.update({ where: { id: user.id }, data: { unionid } });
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

  async logout(userId: number, scope?: string) {
    // 按凭证来源删对应会话：后台凭证只退后台，不会误删店主的小程序登录
    const key = scope === 'admin' ? `session:admin:${userId}` : `session:${userId}`;
    await this.redis.del(key);
    return { ok: true };
  }
}