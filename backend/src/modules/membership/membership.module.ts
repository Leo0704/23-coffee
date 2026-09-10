import { Module, forwardRef } from '@nestjs/common';
import { MembershipAdminService } from './membership.admin.service';
import { MembershipService } from './membership.service';
import { MembershipPublicController } from './membership.public.controller';
import { RechargeService } from './recharge.service';
import { RechargeController } from './recharge.controller';
import { RedeemService } from './redeem.service';
import { RedeemController } from './redeem.controller';
import { PaymentModule } from '../payment/payment.module';
import { MaterialModule } from '../material/material.module';
import { OrderModule } from '../order/order.module';

@Module({
  imports: [forwardRef(() => PaymentModule), MaterialModule, OrderModule],
  controllers: [MembershipPublicController, RechargeController, RedeemController],
  providers: [MembershipAdminService, MembershipService, RechargeService, RedeemService],
  exports: [MembershipAdminService, MembershipService],
})
export class MembershipModule {}
