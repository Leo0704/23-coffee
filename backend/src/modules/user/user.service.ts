import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { aesEncrypt, aesDecrypt, maskPhone, hashPhone } from '../../common/utils/crypto';
import { Errors } from '../../common/utils/business';
import { getPhoneNumberByCode } from '../../common/utils/wx';

@Injectable()
export class UserService {
  constructor(private prisma: PrismaService) {}

  async getMe(userId: number) {
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId } });
    if (!user) throw Errors.authFail();
    const points = user.points ?? 0;
    return {
      userId: user.id,
      nickname: user.nickname,
      avatar: user.avatar,
      role: user.role,
      phone: user.phoneEncrypted ? maskPhone(aesDecrypt(user.phoneEncrypted)) : null,
      gender: user.gender,
      points,
      balance: user.balance ?? 0,
      invitationCode: user.invitationCode,
      birthday: user.birthday
        ? `${user.birthday.getUTCFullYear()}-${String(user.birthday.getUTCMonth() + 1).padStart(2, '0')}-${String(user.birthday.getUTCDate()).padStart(2, '0')}`
        : null,
      birthdayModifyCount: user.birthdayModifyCount ?? 0,
      paidAmountAccum: user.paidAmountAccum ?? 0,
    };
  }

  // 只允许改昵称/头像/性别：显式挑字段，防请求里夹带 role 等提权字段
  async updateMe(userId: number, dto: any) {
    const data: any = {};
    if (dto.nickname !== undefined) data.nickname = dto.nickname;
    if (dto.avatar !== undefined) data.avatar = dto.avatar;
    if (dto.gender !== undefined) data.gender = dto.gender;
    await (this.prisma as any).user.update({ where: { id: userId }, data });
    return { ok: true };
  }

  async savePhone(userId: number, dto: { code: string }) {
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId } });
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
    const existing = await (this.prisma as any).user.findFirst({
      where: { phoneHash, id: { not: userId }, deletedAt: null },
    });
    if (existing) {
      // 管理员号不可被合并/不可被顶替（保护店主账号）
      if (existing.role === 2) throw Errors.noPermission();
      await this.mergeAccounts(userId, existing.id, phone, phoneHash);
      return { ok: true, merged: true };
    }
    // 无撞号：直接绑
    await (this.prisma as any).user.update({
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
    const svc = this.prisma as any;
    await svc.$transaction(async (tx: any) => {
      const keep = await tx.user.findUnique({ where: { id: keepId } });
      const from = await tx.user.findUnique({ where: { id: fromId } });
      if (!keep || !from) throw Errors.authFail();
      // 1. 关联资产改挂 keep（订单/券/积分流水/余额流水/地址/通知）
      const migrate = [
        { m: 'order', f: 'userId' },
        { m: 'userCoupon', f: 'userId' },
        { m: 'pointLog', f: 'userId' },
        { m: 'balanceLog', f: 'userId' },
        { m: 'address', f: 'userId' },
        { m: 'notification', f: 'userId' },
      ];
      for (const t of migrate) {
        await tx[t.m].updateMany({ where: { [t.f]: fromId }, data: { [t.f]: keepId } });
      }
      // 1b. 旧号若是别人的“邀请人”：把这些被邀请人的邀请关系改指 keep，避免奖励发到已删的空号
      await tx.user.updateMany({ where: { invitedBy: fromId }, data: { invitedBy: keepId } });
      // 2. 数值累加（积分/余额/累计消费/生日修改次数取大者）
      const keepData: any = {
        points: (keep.points || 0) + (from.points || 0),
        balance: (keep.balance || 0) + (from.balance || 0),
        paidAmountAccum: (keep.paidAmountAccum || 0) + (from.paidAmountAccum || 0),
        lotteryChances: (keep.lotteryChances || 0) + (from.lotteryChances || 0),
        couponMilestoneLevel: Math.max(keep.couponMilestoneLevel || 0, from.couponMilestoneLevel || 0),
      };
      // 3. 保留较完整资料：keep 没昵称/头像/生日而 from 有 → 补全；keep 没邀请人而 from 有 → 继承邀请关系
      if (!keep.nickname && from.nickname) keepData.nickname = from.nickname;
      if (!keep.avatar && from.avatar) keepData.avatar = from.avatar;
      if (!keep.birthday && from.birthday) {
        keepData.birthday = from.birthday;
        keepData.birthdayModifyCount = from.birthdayModifyCount || 0;
      }
      if (!keep.invitedBy && from.invitedBy) keepData.invitedBy = from.invitedBy;
      if (!keep.unionid && from.unionid) keepData.unionid = from.unionid;
      // 手机号绑到 keep
      keepData.phoneEncrypted = aesEncrypt(phone);
      keepData.phoneHash = phoneHash;
      keepData.phoneTail = phone.slice(-4);
      await tx.user.update({ where: { id: keepId }, data: keepData });
      // 4. 旧号作废：解绑手机号/unionid/邀请码（防唯一冲突），软删停用
      await tx.user.update({
        where: { id: fromId },
        data: {
          phoneEncrypted: null,
          phoneHash: null,
          phoneTail: null,
          unionid: null,
          invitationCode: `old${fromId}_${Date.now()}`.slice(0, 16),
          points: 0,
          balance: 0,
          paidAmountAccum: 0,
          lotteryChances: 0,
          mergedIntoId: keepId,
          deletedAt: new Date(),
          status: 0,
        },
      });
    });
  }

  // 我的优惠券列表：可用的排在前面，其余按到期时间
  async listCoupons(userId: number) {
    const now = new Date();
    const list = await (this.prisma as any).userCoupon.findMany({
      where: { userId },
      include: { coupon: true },
      orderBy: [{ status: 'asc' }, { validTo: 'asc' }],
    });
    return list.map((uc: any) => {
      const expired = uc.status === 1 && uc.validTo < now;
      const status = expired ? 3 : uc.status; // 1未用 2已用 3已过期 4已作废
      return {
        id: uc.id,
        name: uc.coupon.name,
        type: uc.coupon.type,
        thresholdCents: uc.coupon.thresholdCents,
        discountCents: uc.coupon.discountCents,
        discountRate: uc.coupon.discountRate != null ? Number(uc.coupon.discountRate) : null,
        status,
        usable: status === 1,
        validFrom: uc.validFrom,
        validTo: uc.validTo,
      };
    });
  }

  async listAddresses(userId: number) {
    const list = await (this.prisma as any).address.findMany({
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
      await (this.prisma as any).address.updateMany({ where: { userId }, data: { isDefault: 0 } });
    }
    return (this.prisma as any).address.create({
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
      await (this.prisma as any).address.updateMany({ where: { userId }, data: { isDefault: 0 } });
    }
    const data: any = {};
    for (const k of ['receiver', 'province', 'city', 'district', 'detail', 'tag', 'longitude', 'latitude', 'isDefault']) {
      if (dto[k] !== undefined) data[k] = dto[k];
    }
    if (dto.phone !== undefined) data.phoneEncrypted = aesEncrypt(dto.phone);
    return (this.prisma as any).address.updateMany({ where: { id, userId }, data });
  }

  async delAddress(userId: number, id: number) {
    await (this.prisma as any).address.deleteMany({ where: { id, userId } });
    return { ok: true };
  }
}