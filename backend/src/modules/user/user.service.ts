import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { aesEncrypt, aesDecrypt, maskPhone, hashPhone } from '../../common/utils/crypto';
import { Errors } from '../../common/utils/business';
import { getPhoneNumberByCode } from '../../common/utils/wx';
import { MembershipService } from '../membership/membership.service';

@Injectable()
export class UserService {
  constructor(private prisma: PrismaService, private membership: MembershipService) {}

  async getMe(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw Errors.authFail();
    return {
      userId: user.id,
      nickname: user.nickname,
      avatar: user.avatar,
      role: user.role,
      phone: user.phoneEncrypted ? maskPhone(aesDecrypt(user.phoneEncrypted)) : null,
      gender: user.gender,
    };
  }

  // 只允许改昵称/头像/性别/生日：显式挑字段，防请求里夹带 role 等提权字段
  async updateMe(userId: number, dto: any) {
    const data: any = {};
    if (dto.nickname !== undefined) data.nickname = dto.nickname;
    if (dto.avatar !== undefined) data.avatar = dto.avatar;
    if (dto.gender !== undefined) data.gender = dto.gender;
    await this.prisma.user.update({ where: { id: userId }, data });
    // 生日：写入会员账户（生日礼/营销事件源）；只认 YYYY-MM-DD，不合法直接忽略防脏数据
    if (dto.birthday !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(String(dto.birthday))) {
      const d = new Date(`${dto.birthday}T00:00:00.000Z`);
      if (!Number.isNaN(d.getTime())) {
        const normal = await this.prisma.memberLevel.findFirst({ where: { isActive: 1 }, orderBy: { threshold: 'asc' } });
        await this.prisma.memberAccount.upsert({
          where: { userId },
          update: { birthday: d },
          create: { userId, birthday: d, levelId: normal?.id ?? 1 },
        });
      }
    }
    return { ok: true };
  }

  async savePhone(userId: number, dto: { code: string }) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw Errors.authFail();
    if (!dto.code) throw Errors.phoneNotAuth();
    // 新协议：前端 getPhoneNumber 返回 code，服务端用 access_token 换手机号
    let phone = '';
    try {
      phone = await getPhoneNumberByCode(dto.code);
    } catch {
      throw Errors.wxApiError();
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) throw Errors.phoneFormat();
    const phoneHash = hashPhone(phone);
    // 该手机号已绑在别的号上：执行账号合并（会员=手机号，微信只是钥匙）。
    // 只撞“存活”的号——已软删的历史号不再参与，避免合并到死号。
    const existing = await this.prisma.user.findFirst({
      where: { phoneHash, id: { not: userId }, deletedAt: null },
    });
    if (existing) {
      // 管理员号不可被合并/不可被顶替（保护店主账号）
      if (existing.role === 2) throw Errors.noPermission();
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
      if (!keep || !from) throw Errors.authFail();
      // 1. 关联数据改挂 keep（订单/地址/通知）
      const migrate = [
        { m: 'order', f: 'userId' },
        { m: 'address', f: 'userId' },
        { m: 'notification', f: 'userId' },
      ];
      for (const t of migrate) {
        await tx[t.m].updateMany({ where: { [t.f]: fromId }, data: { [t.f]: keepId } });
      }
      const keepData: any = {};
      // 保留较完整资料：keep 没昵称/头像而 from 有 → 补全
      if (!keep.nickname && from.nickname) keepData.nickname = from.nickname;
      if (!keep.avatar && from.avatar) keepData.avatar = from.avatar;
      if (!keep.unionid && from.unionid) keepData.unionid = from.unionid;
      // 手机号绑到 keep
      keepData.phoneEncrypted = aesEncrypt(phone);
      keepData.phoneHash = phoneHash;
      keepData.phoneTail = phone.slice(-4);
      await tx.user.update({ where: { id: keepId }, data: keepData });
      // 旧号作废：解绑手机号/unionid（防唯一冲突），软删停用
      await tx.user.update({
        where: { id: fromId },
        data: {
          phoneEncrypted: null,
          phoneHash: null,
          phoneTail: null,
          unionid: null,
          invitationCode: `old${fromId}_${Date.now()}`.slice(0, 16),
          mergedIntoId: keepId,
          deletedAt: new Date(),
          status: 0,
        },
      });
      await this.membership.mergeAccountsInTx(tx, keepId, fromId);
    });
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