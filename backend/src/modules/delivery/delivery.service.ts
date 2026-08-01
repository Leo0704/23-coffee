import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Errors } from '../../common/utils/business';

@Injectable()
export class DeliveryService {
  constructor(private prisma: PrismaService) {}

  async calc(dto: { shopId: number; addressId?: number; longitude?: number; latitude?: number }) {
    const shop = await (this.prisma as any).shop.findUnique({ where: { id: dto.shopId } });
    if (!shop) throw Errors.paramInvalid('店铺不存在');
    if (shop.deliveryRadiusKm == null || shop.deliveryFeePerKm == null) {
      return { deliveryFee: 0, withinRange: true, distanceKm: 0 };
    }
    if (!dto.longitude || !dto.latitude || !shop.longitude || !shop.latitude) {
      return { deliveryFee: 0, withinRange: true, distanceKm: 0 };
    }
    const distance = this.haversine(Number(shop.latitude), Number(shop.longitude), Number(dto.latitude), Number(dto.longitude));
    if (distance > Number(shop.deliveryRadiusKm)) throw Errors.outOfRange();
    const fee = Math.ceil(distance) * shop.deliveryFeePerKm;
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