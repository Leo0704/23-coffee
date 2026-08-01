import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { aesEncrypt, aesDecrypt, maskPhone, hashPhone } from '../../common/utils/crypto';
import { Errors } from '../../common/utils/business';
import { code2Session } from '../../common/utils/wx';
import * as crypto from 'crypto';

@Injectable()
export class UserService {
  constructor(private prisma: PrismaService) {}

  async getMe(userId: number) {
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId } });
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

  // 只允许改昵称/头像/性别：显式挑字段，防请求里夹带 role、lotteryChances 等提权字段
  async updateMe(userId: number, dto: any) {
    const data: any = {};
    if (dto.nickname !== undefined) data.nickname = dto.nickname;
    if (dto.avatar !== undefined) data.avatar = dto.avatar;
    if (dto.gender !== undefined) data.gender = dto.gender;
    await (this.prisma as any).user.update({ where: { id: userId }, data });
    return { ok: true };
  }

  async savePhone(userId: number, dto: { encryptedData: string; iv: string; code: string }) {
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId } });
    if (!user) throw Errors.authFail();
    if (!dto.code || !dto.encryptedData || !dto.iv) throw Errors.phoneFormat();
    // 微信手机号密文必须用 code 换取的 session_key 解密（不能拿 APPID 拼 key）
    let phone = '';
    try {
      const session = await code2Session(dto.code);
      const data = this.decryptWxData(session.session_key, dto.encryptedData, dto.iv);
      phone = data.purePhoneNumber || data.phoneNumber || '';
    } catch {
      throw Errors.phoneFormat();
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) throw Errors.phoneFormat();
    await (this.prisma as any).user.update({
      where: { id: userId },
      data: { phoneEncrypted: aesEncrypt(phone), phoneHash: hashPhone(phone) },
    });
    return { ok: true };
  }

  // 用微信 session_key 解密小程序返回的加密数据（AES-128-CBC，key/iv/密文均为 base64）
  private decryptWxData(sessionKey: string, encryptedData: string, iv: string): any {
    const decipher = crypto.createDecipheriv(
      'aes-128-cbc',
      Buffer.from(sessionKey, 'base64'),
      Buffer.from(iv, 'base64'),
    );
    decipher.setAutoPadding(true);
    const decoded = Buffer.concat([
      decipher.update(Buffer.from(encryptedData, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    return JSON.parse(decoded);
  }

  // 抽奖奖池兜底：数据库未配置任何奖品时使用的默认奖池（管理端可随时增删改）
  private readonly DEFAULT_LOTTERY_POOL = [
    { name: '新人无门槛3元券', type: 2, thresholdCents: null as number | null, discountCents: 300, validDays: 30, weight: 34 },
    { name: '新人无门槛5元券', type: 2, thresholdCents: null as number | null, discountCents: 500, validDays: 30, weight: 26 },
    { name: '满60减8券', type: 1, thresholdCents: 6000, discountCents: 800, validDays: 30, weight: 20 },
    { name: '满120减15券', type: 1, thresholdCents: 12000, discountCents: 1500, validDays: 30, weight: 13 },
    { name: '满200减30券', type: 1, thresholdCents: 20000, discountCents: 3000, validDays: 30, weight: 6 },
    { name: '免单券', type: 4, thresholdCents: null as number | null, discountCents: 0, validDays: 90, weight: 1 },
  ];

  // 奖池从数据库读取（管理端在「抽奖设置」维护）；空库时退回默认奖池
  private async loadLotteryPool(): Promise<any[]> {
    const prizes = await (this.prisma as any).lotteryPrize.findMany({
      where: { enabled: 1 },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    if (!prizes || prizes.length === 0) return this.DEFAULT_LOTTERY_POOL;
    return prizes.map((p: any) => ({
      id: p.id,
      name: p.name,
      type: p.type,
      thresholdCents: p.thresholdCents,
      discountCents: p.discountCents,
      validDays: p.validDays,
      weight: p.weight,
    }));
  }

  private poolForClient(pool: any[]) {
    return pool.map((p) => ({
      name: p.name,
      type: p.type,
      thresholdCents: p.thresholdCents,
      discountCents: p.discountCents,
    }));
  }

  // 抽奖页初始化：奖池（转盘格子）+ 剩余抽奖次数
  async getLottery(userId: number) {
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId } });
    if (!user) throw Errors.authFail();
    const pool = await this.loadLotteryPool();
    return { chances: user.lotteryChances ?? 0, pool: this.poolForClient(pool) };
  }

  // 抽一次：消耗 1 次机会，加权随机命中一张券并发放（免单券为极低概率大奖）
  async drawLottery(userId: number) {
    const user = await (this.prisma as any).user.findUnique({ where: { id: userId } });
    if (!user) throw Errors.authFail();
    if (!user.lotteryChances) throw Errors.lotteryDone();

    const pool = await this.loadLotteryPool();
    const totalWeight = pool.reduce((s: number, p: any) => s + p.weight, 0);
    let r = Math.random() * totalWeight;
    let idx = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      if (r < pool[i].weight) { idx = i; break; }
      r -= pool[i].weight;
    }
    const picked = pool[idx];

    // 券模板按名称复用，缺则自动建
    let coupon = await (this.prisma as any).coupon.findFirst({ where: { name: picked.name } });
    if (!coupon) {
      coupon = await (this.prisma as any).coupon.create({
        data: {
          name: picked.name,
          type: picked.type,
          thresholdCents: picked.thresholdCents,
          discountCents: picked.discountCents,
          validDays: picked.validDays,
          perUserLimit: 1,
          sponsor: 1,
        },
      });
    }

    const now = new Date();
    const validTo = new Date(now.getTime() + picked.validDays * 86400000);
    // 原子扣次数 + 发券：只有剩余次数 > 0 时才扣减成功，防并发重复抽
    await (this.prisma as any).$transaction(async (tx: any) => {
      const marked = await tx.user.updateMany({
        where: { id: userId, lotteryChances: { gt: 0 } },
        data: { lotteryChances: { decrement: 1 } },
      });
      if (marked.count !== 1) throw Errors.lotteryDone();
      await tx.userCoupon.create({
        data: { userId, couponId: coupon.id, status: 1, validFrom: now, validTo },
      });
    });

    return {
      index: idx,
      name: picked.name,
      type: picked.type,
      thresholdCents: picked.thresholdCents,
      discountCents: picked.discountCents,
      validTo,
    };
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