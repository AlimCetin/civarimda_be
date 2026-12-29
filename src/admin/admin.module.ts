import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { User } from '../entities/user.entity';
import { UserCredentials } from '../entities/user-credentials.entity';
import { ActivityLog } from '../entities/activity-log.entity';
import { SecurityAuditLog } from '../entities/security-audit-log.entity';
import { Post } from '../entities/post.entity';
import { DeviceToken } from '../entities/device-token.entity';
import { PushCampaign } from '../entities/push-campaign.entity';
import { BusinessReferralCode } from '../entities/business-referral-code.entity';
import { Ad } from '../entities/ad.entity';
import { Campaign } from '../entities/campaign.entity';
import { Appointment } from '../entities/appointment.entity';
import { Notification } from '../entities/notification.entity';
import { AdminGuard } from '../common/guards/admin.guard';
import { ModeratorGuard } from '../common/guards/moderator.guard';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      User,
      UserCredentials,
      ActivityLog,
      SecurityAuditLog,
      Post,
      DeviceToken,
      PushCampaign,
      BusinessReferralCode,
      Ad,
      Campaign,
      Appointment,
      Notification,
    ]),
  ],
  controllers: [AdminController],
  providers: [AdminService, AdminGuard, ModeratorGuard],
  exports: [AdminService],
})
export class AdminModule {}
