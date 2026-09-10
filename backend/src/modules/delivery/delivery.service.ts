import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';

@Injectable()
export class DeliveryService {
  constructor(private prisma: PrismaService) {}

  async calc(dto: { shopId: number; addressId?: number; longitude?: number; latitude?: number }) {
    const shop = await this.prisma.shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw new BizError(ErrorCode.VALIDATION_ERROR, '店铺不存在');
    if (shop.deliveryRadiusKm == null) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '本店暂不支持配送');
    }
    if (!dto.longitude || !dto.latitude || !shop.longitude || !shop.latitude) {
      // 区分“店铺没设位置”与“收货地址没定位”，别让店主误以为是顾客地址问题
      if (!shop.longitude || !shop.latitude) {
        throw new BizError(ErrorCode.VALIDATION_ERROR, '店铺未设置位置（请在后台“店铺设置 → 店铺位置”里选点保存）');
      }
      throw new BizError(ErrorCode.VALIDATION_ERROR, '收货地址缺少定位，请重新选择地址');
    }
    const distance = this.haversine(Number(shop.latitude), Number(shop.longitude), Number(dto.latitude), Number(dto.longitude));
    if (distance > Number(shop.deliveryRadiusKm)) throw new BizError(ErrorCode.DELIVERY_ADDRESS_INVALID);
    // ≤1km（含） / 1km以上不到3km / ≥3km（含）
    let fee: number | null = null;
    if (distance <= 1) fee = shop.deliveryFeeWithin1;
    else if (distance < 3) fee = shop.deliveryFee1to3;
    else fee = shop.deliveryFeeFrom3;
    if (fee == null) throw new BizError(ErrorCode.VALIDATION_ERROR, '本店暂未设置该距离的配送费');
    return { deliveryFee: fee, withinRange: true, distanceKm: Number(distance.toFixed(2)) };
  }

  private haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }
}