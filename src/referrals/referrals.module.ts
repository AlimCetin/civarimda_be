import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BusinessReferralCode } from '../entities/business-referral-code.entity';
import { ReferralAttribution } from '../entities/referral-attribution.entity';
import { ReferralReward } from '../entities/referral-reward.entity';
import { User } from '../entities/user.entity';
import { AdPackage } from '../entities/ad-package.entity';
import { AdPurchase } from '../entities/ad-purchase.entity';
import { AdminGuard } from '../common/guards/admin.guard';
import { ReferralsController } from './referrals.controller';
import { ReferralPublicController } from './referral-public.controller';
import { ReferralsService } from './referrals.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      BusinessReferralCode,
      ReferralAttribution,
      ReferralReward,
      User,
      AdPackage,
      AdPurchase,
    ]),
  ],
  controllers: [ReferralsController, ReferralPublicController],
  providers: [ReferralsService, AdminGuard],
  exports: [ReferralsService],
})
export class ReferralsModule {}
