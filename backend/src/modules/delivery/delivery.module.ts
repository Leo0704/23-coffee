import { Module } from '@nestjs/common';
import { DeliveryService } from './delivery.service';

// 运费计算服务：由订单模块（下单预览/创建）内部调用，无独立 HTTP 接口
@Module({
  providers: [DeliveryService],
  exports: [DeliveryService],
})
export class DeliveryModule {}
