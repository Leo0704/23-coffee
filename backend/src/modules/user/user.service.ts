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
    // 一个手机号只绑一个账号，防止客服/店主联系错人
    const existing = await (this.prisma as any).user.findFirst({
      where: { phoneHash: hashPhone(phone), id: { not: userId } },
    });
    if (existing) throw Errors.phoneDuplicated();
    await (this.prisma as any).user.update({
      where: { id: userId },
      data: { phoneEncrypted: aesEncrypt(phone), phoneHash: hashPhone(phone) },
    });
    return { ok: true };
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
    return list.map((a: any) => ({
      ...a,
      phone: maskPhone(aesDecrypt(a.phoneEncrypted)),
    }));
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