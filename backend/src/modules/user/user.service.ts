import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { aesEncrypt, aesDecrypt, maskPhone, hashPhone } from '../../common/utils/crypto';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { getPhoneNumberByCode } from '../../common/utils/wx';

@Injectable()
export class UserService {
  private readonly logger = new Logger('User');
  constructor(private prisma: PrismaService, private redis: RedisService) {}

  async getMe(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BizError(ErrorCode.JWT_INVALID);
    return {
      userId: user.id,
      nickname: user.nickname,
      avatar: user.avatar,
      role: user.role,
      phone: user.phoneEncrypted ? maskPhone(aesDecrypt(user.phoneEncrypted)) : null,
      gender: user.gender,
      balance: user.balance ?? 0,
      invitationCode: user.invitationCode,
    };
  }

  // 只允许改昵称/头像/性别：显式挑字段，防请求里夹带 role 等提权字段
  async updateMe(userId: number, dto: any) {
    const data: any = {};
    if (dto.nickname !== undefined) data.nickname = dto.nickname;
    if (dto.avatar !== undefined) data.avatar = dto.avatar;
    if (dto.gender !== undefined) data.gender = dto.gender;
    await this.prisma.user.update({ where: { id: userId }, data });
    return { ok: true };
  }

  async savePhone(userId: number, dto: { code: string }) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw new BizError(ErrorCode.JWT_INVALID); // 已合并作废的旧号不能再绑号（防僵尸身份反向合并）
    if (!dto.code) throw new BizError(ErrorCode.PHONE_VERIFICATION_FAILED);
    // 新协议：前端 getPhoneNumber 返回 code，服务端用 access_token 换手机号
    let phone = '';
    try {
      phone = await getPhoneNumberByCode(dto.code);
    } catch {
      throw new BizError(ErrorCode.WX_PAY_FAILED);
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) throw new BizError(ErrorCode.VALIDATION_ERROR, '手机号格式错误');
    const phoneHash = hashPhone(phone);
    // 该手机号已绑在别的号上：执行账号合并（会员=手机号，微信只是钥匙）。
    // 只撞“存活”的号——已软删的历史号不再参与，避免合并到死号。
    const existing = await this.prisma.user.findFirst({
      where: { phoneHash, id: { not: userId }, deletedAt: null },
    });
    if (existing) {
      // 管理员号不可被合并/不可被顶替（保护店主账号）
      if (existing.role === 2) throw new BizError(ErrorCode.PERMISSION_DENIED);
      await this.mergeAccounts(userId, existing.id, phone, phoneHash);
      return { ok: true, merged: true };
    }
    // 无撞号：直接绑
    await this.prisma.user.update({
      where: { id: userId },
      data: { phoneEncrypted: aesEncrypt(phone), phoneHash, phoneTail: phone.slice(-4) },
    });
    return { ok: true, merged: false };
  }

  /**
   * 账号合并：keepId(当前登录号，保留) 吸收 fromId(旧号，作废)。
   * 资产迁移 + 数值累加 + 旧号停用，单事务，失败全回滚。
   */
  private async mergeAccounts(keepId: number, fromId: number, phone: string, phoneHash: string) {
    const svc = this.prisma;
    await svc.$transaction(async (tx: Prisma.TransactionClient) => {
      const keep = await tx.user.findUnique({ where: { id: keepId } });
      const from = await tx.user.findUnique({ where: { id: fromId } });
      if (!keep || !from) throw new BizError(ErrorCode.JWT_INVALID);
      // 1. 关联数据改挂 keep（订单/地址/通知）
      // 只列 schema 里真实存在的 delegate：userCoupon/pointLog/grantLog 已删表，
      // 残留会让 tx.xxx 为 undefined → TypeError → 整个合并事务回滚。
      const migrate = [
        { m: 'order', f: 'userId' },
        { m: 'address', f: 'userId' },
        { m: 'notification', f: 'userId' },
        { m: 'balanceLog', f: 'userId' },
        { m: 'rechargeOrder', f: 'userId' },
        { m: 'freeCup', f: 'userId' },
        { m: 'lotteryTicket', f: 'userId' },
        { m: 'lotteryDrawLog', f: 'userId' },
        { m: 'lotteryBoxSlot', f: 'userId' },
        { m: 'orderGroup', f: 'userId' },
        { m: 'paymentTransaction', f: 'userId' },
      ];
      for (const t of migrate) {
        // t.m 是运行时字符串，Prisma 的 TransactionClient 无字符串索引签名，这里用 as any 取 delegate
        await (tx as any)[t.m].updateMany({ where: { [t.f]: fromId }, data: { [t.f]: keepId } });
      }
      const keepData: any = {};
      // 保留较完整资料：keep 没昵称/头像而 from 有 → 补全
      if (!keep.nickname && from.nickname) keepData.nickname = from.nickname;
      if (!keep.avatar && from.avatar) keepData.avatar = from.avatar;
      if (!keep.unionid && from.unionid) keepData.unionid = from.unionid;
      // 邀请关系：keep 自己没被邀请过时，继承旧号的关系（老带新奖励还会发给同一个人）
      if (!keep.invitedBy && from.invitedBy && Number(from.invitedBy) !== Number(keepId) && Number(from.invitedBy) !== Number(fromId)) {
        keepData.invitedBy = from.invitedBy;
      }
      // 手机号绑到 keep
      keepData.phoneEncrypted = aesEncrypt(phone);
      keepData.phoneHash = phoneHash;
      keepData.phoneTail = phone.slice(-4);
      keepData.balance = (keep.balance || 0) + (from.balance || 0);
      // 会员资格不能因合并丢失：只升不降，不覆盖 keep 已有的更高等级
      if (Number(from.memberLevel) > Number(keep.memberLevel)) keepData.memberLevel = from.memberLevel;
      await tx.user.update({ where: { id: keepId }, data: keepData });
      // 别人原本挂在旧号名下的邀请关系改挂 keep，否则旧号 status=0 后老带新杯发不出去
      await tx.user.updateMany({
        where: { invitedBy: fromId, id: { not: keepId } }, // 排除 keep，避免自己邀请自己
        data: { invitedBy: keepId },
      });
      // 旧号作废：解绑手机号/unionid（防唯一冲突），软删停用
      await tx.user.update({
        where: { id: fromId },
        data: {
          phoneEncrypted: null,
          phoneHash: null,
          phoneTail: null,
          unionid: null,
          invitationCode: `old${fromId}_${Date.now()}`.slice(0, 16),
          balance: 0,
          mergedIntoId: keepId,
          deletedAt: new Date(),
          status: 0,
        },
      });
    });
    // 旧号登录会话一并作废：守卫只认 Redis 里的 session:{uid}，不删的话旧微信的旧 token 在过期前仍能以已注销身份调接口（还可能再次绑号反向合并）。删失败不回滚合并（资产已迁移），只记日志，下次登录覆盖/过期兜底。
    try {
      await this.redis.del(`session:${fromId}`);
    } catch (e: any) {
      this.logger.warn({ fromId, err: e?.message || e }, 'merged user session revoke failed');
    }
  }

  async listAddresses(userId: number) {
    const list = await this.prisma.address.findMany({
      where: { userId },
      orderBy: [{ isDefault: 'desc' }, { id: 'desc' }],
    });
    return list.map((a: any) => {
      const { phoneEncrypted, ...rest } = a;
      return { ...rest, phone: phoneEncrypted ? aesDecrypt(phoneEncrypted) : '' };
    });
  }

  async addAddress(userId: number, dto: any) {
    if (dto.isDefault) {
      await this.prisma.address.updateMany({ where: { userId }, data: { isDefault: 0 } });
    }
    return this.prisma.address.create({
      data: {
        userId,
        receiver: dto.receiver,
        phoneEncrypted: aesEncrypt(dto.phone),
        province: dto.province,
        city: dto.city,
        district: dto.district,
        detail: dto.detail,
        tag: dto.tag,
        longitude: dto.longitude,
        latitude: dto.latitude,
        isDefault: dto.isDefault ? 1 : 0,
      },
    });
  }

  // 地址更新也只认白名单字段：防请求里夹带 userId 把地址过户给别人
  async updateAddress(userId: number, id: number, dto: any) {
    if (dto.isDefault) {
      await this.prisma.address.updateMany({ where: { userId }, data: { isDefault: 0 } });
    }
    const data: any = {};
    for (const k of ['receiver', 'province', 'city', 'district', 'detail', 'tag', 'longitude', 'latitude', 'isDefault']) {
      if (dto[k] !== undefined) data[k] = dto[k];
    }
    if (dto.phone !== undefined) data.phoneEncrypted = aesEncrypt(dto.phone);
    return this.prisma.address.updateMany({ where: { id, userId }, data });
  }

  async delAddress(userId: number, id: number) {
    await this.prisma.address.deleteMany({ where: { id, userId } });
    return { ok: true };
  }
}