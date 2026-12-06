import { Module } from '@nestjs/common';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from './config/config.module';
import { ConfigService } from '@nestjs/config';
import { DatabaseModule } from './config/database.config';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { PostsModule } from './posts/posts.module';
import { MessagesModule } from './messages/messages.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ReportsModule } from './reports/reports.module';
import { AdminModule } from './admin/admin.module';
import { AdsModule } from './ads/ads.module';
import { CampaignsModule } from './campaigns/campaigns.module';
import { PlacesModule } from './places/places.module';
import { SettingsModule } from './settings/settings.module';
import { FeedbackModule } from './feedback/feedback.module';
import { NewsModule } from './news/news.module';
import { PaymentsModule } from './payments/payments.module';
import { StorageModule } from './common/storage/storage.module';
import { ErrorTrackingModule } from './error-tracking/error-tracking.module';
import { AppointmentsModule } from './appointments/appointments.module';
import { AppVersionsModule } from './app-versions/app-versions.module';
import { OtaUpdatesModule } from './ota-updates/ota-updates.module';
import { ConfessionsModule } from './confessions/confessions.module';
import { ReferralsModule } from './referrals/referrals.module';
import { AppController } from './app.controller';
import { AppLoggerService } from './common/logger/logger.service';
import { RedisModule } from './common/redis/redis.module';
import { RedisService } from './common/redis/redis.service';
import { RedisThrottlerStorage } from './common/throttler/redis-throttler.storage';
import { HealthModule } from './health/health.module';

@Module({
  imports: [
    ConfigModule,
    RedisModule,
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule, RedisModule],
      inject: [ConfigService, RedisService],
      useFactory: (configService: ConfigService, redisService: RedisService) => {
        const rawTtl = Number(configService.get<number>('THROTTLE_TTL', 60000));
        // @nestjs/throttler v6 milisaniye bekler; eski env'de saniye (örn. 60) verilmişse otomatik ms'ye çevir
        const ttlMs = Number.isFinite(rawTtl) && rawTtl > 0 ? (rawTtl < 1000 ? rawTtl * 1000 : rawTtl) : 60000;
        const limit = Number(configService.get<number>('THROTTLE_LIMIT', 100)) || 100;
        return {
          throttlers: [{ ttl: ttlMs, limit }],
          storage: new RedisThrottlerStorage(redisService),
        };
      },
    }),
    DatabaseModule,
    HealthModule,
    AuthModule,
    UsersModule,
    PostsModule,
    MessagesModule,
    NotificationsModule,
    ReportsModule,
    AdminModule,
    AdsModule,
    CampaignsModule,
    PlacesModule,
    SettingsModule,
    FeedbackModule,
    NewsModule,
    PaymentsModule,
    StorageModule,
    ErrorTrackingModule,
    AppointmentsModule,
    AppVersionsModule,
    OtaUpdatesModule,
    ConfessionsModule,
    ReferralsModule,
  ],
  controllers: [AppController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    AppLoggerService,
  ],
  exports: [AppLoggerService],
})
export class AppModule { }
