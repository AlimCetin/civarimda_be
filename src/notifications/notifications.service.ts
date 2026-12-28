import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { Repository, In, IsNull } from 'typeorm';
import { App, ServiceAccount, cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { Notification } from '../entities/notification.entity';
import { DeviceToken } from '../entities/device-token.entity';
import { User } from '../entities/user.entity';
import { RedisService } from '../common/redis/redis.service';
import { getMutuallyBlockedUserIds } from '../common/utils/block.util';

export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private firebaseInitialized = false;
  private firebaseInitAttempted = false;

  constructor(
    @InjectRepository(Notification) private notificationRepository: Repository<Notification>,
    @InjectRepository(DeviceToken) private deviceTokenRepository: Repository<DeviceToken>,
    @InjectRepository(User) private userRepository: Repository<User>,
    private readonly redisService: RedisService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  async getUserNotifications(userId: string, page: number = 1, limit: number = 20) {
    const skip = (page - 1) * limit;
    const maxLimit = Math.min(limit, 50);
    const blockedSet = await getMutuallyBlockedUserIds(this.userRepository, userId);

    const qb = this.notificationRepository
      .createQueryBuilder('n')
      .where('n.userId = :userId', { userId })
      .andWhere('n.deletedAt IS NULL');

    if (blockedSet.size > 0) {
      qb.andWhere('(n.fromUserId IS NULL OR n.fromUserId NOT IN (:...blockedIds))', {
        blockedIds: Array.from(blockedSet),
      });
    }

    const notifications = await qb
      .orderBy('n.createdAt', 'DESC')
      .skip(skip)
      .take(maxLimit)
      .getMany();

    const fromUserIds = Array.from(new Set(notifications.map((n) => n.fromUserId).filter(Boolean)));
    let fromUserMap = new Map<string, User>();
    if (fromUserIds.length > 0) {
      const users = await this.userRepository.find({
        where: { id: In(fromUserIds) },
        select: ['id', 'fullName', 'avatar'],
      });
      fromUserMap = new Map(users.map((u) => [u.id, u]));
    }

    return {
      notifications: notifications.map((notification) => {
        const fromUser = fromUserMap.get(notification.fromUserId);
        return {
          id: notification.id,
          _id: notification.id,
          type: notification.type,
          fromUser: {
            id: notification.fromUserId,
            _id: notification.fromUserId,
            username: fromUser?.fullName || '',
            fullName: fromUser?.fullName || '',
            avatar: fromUser?.avatar || null,
          },
          postId: notification.postId || null,
          postOwnerName: notification.postOwnerName || null,
          isFollowerNotification: notification.isFollowerNotification || false,
          read: notification.read || false,
          createdAt: notification.createdAt,
        };
      }),
      pagination: {
        page,
        limit: maxLimit,
        hasMore: notifications.length === maxLimit,
      },
    };
  }

  async markAsRead(notificationId: string, userId: string) {
    const notification = await this.notificationRepository.findOne({
      where: { id: notificationId, userId, deletedAt: IsNull(), read: false },
    });

    if (notification) {
      notification.read = true;
      await this.notificationRepository.save(notification);

      const cacheKey = `notification:unread:${userId}`;
      const cached = await this.redisService.get(cacheKey);
      if (cached !== null) {
        const currentCount = parseInt(cached);
        if (currentCount > 0) {
          await this.redisService.set(cacheKey, (currentCount - 1).toString(), 60);
        } else {
          await this.redisService.del(cacheKey);
        }
      }
    }
  }

  async markAllAsRead(userId: string) {
    await this.notificationRepository.update(
      { userId, read: false, deletedAt: IsNull() },
      { read: true },
    );

    await this.redisService.set(`notification:unread:${userId}`, '0', 60);
  }

  async getUnreadCount(userId: string): Promise<number> {
    const cacheKey = `notification:unread:${userId}`;

    const cached = await this.redisService.get(cacheKey);
    if (cached !== null) {
      return parseInt(cached);
    }

    const count = await this.notificationRepository.count({
      where: { userId, read: false, deletedAt: IsNull() },
    });

    await this.redisService.set(cacheKey, count.toString(), 60);
    return count;
  }

  async incrementUnreadCount(userId: string): Promise<void> {
    const cacheKey = `notification:unread:${userId}`;
    const cached = await this.redisService.get(cacheKey);

    if (cached !== null) {
      await this.redisService.incr(cacheKey);
      await this.redisService.expire(cacheKey, 60);
    } else {
      await this.redisService.set(cacheKey, '1', 60);
    }
  }

  async invalidateUnreadCount(userId: string): Promise<void> {
    await this.redisService.del(`notification:unread:${userId}`);
  }

  private ensureFirebaseApp(): App | null {
    const existingApps = getApps();
    if (this.firebaseInitialized && existingApps.length > 0) {
      return existingApps[0];
    }
    if (this.firebaseInitAttempted) {
      return existingApps.length > 0 ? existingApps[0] : null;
    }
    this.firebaseInitAttempted = true;

    try {
      if (existingApps.length > 0) {
        this.firebaseInitialized = true;
        return existingApps[0];
      }

      const rawJson = this.configService?.get<string>('FIREBASE_SERVICE_ACCOUNT_JSON') || process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      const base64Json = this.configService?.get<string>('FIREBASE_SERVICE_ACCOUNT_BASE64') || process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
      let serviceAccount: ServiceAccount | null = null;

      if (rawJson?.trim()) {
        serviceAccount = JSON.parse(rawJson.trim()) as ServiceAccount;
      } else if (base64Json?.trim()) {
        const decoded = Buffer.from(base64Json.trim(), 'base64').toString('utf8');
        serviceAccount = JSON.parse(decoded) as ServiceAccount;
      } else {
        const projectId = this.configService?.get<string>('FIREBASE_PROJECT_ID') || process.env.FIREBASE_PROJECT_ID;
        const clientEmail = this.configService?.get<string>('FIREBASE_CLIENT_EMAIL') || process.env.FIREBASE_CLIENT_EMAIL;
        const privateKey = (this.configService?.get<string>('FIREBASE_PRIVATE_KEY') || process.env.FIREBASE_PRIVATE_KEY)?.replace(/\\n/g, '\n');
        if (projectId && clientEmail && privateKey) {
          serviceAccount = { projectId, clientEmail, privateKey };
        }
      }

      if (!serviceAccount) {
        this.logger.warn('Firebase service account yapılandırılmamış; arka plan push bildirimleri devre dışı.');
        return null;
      }

      const app = initializeApp({
        credential: cert(serviceAccount),
      });
      this.firebaseInitialized = true;
      this.logger.log('Firebase Admin SDK push servisi başlatıldı.');
      return app;
    } catch (error) {
      this.logger.error(`Firebase Admin başlatılamadı: ${(error as Error).message}`);
      return null;
    }
  }

  async registerDeviceToken(params: {
    userId: string;
    token: string;
    platform?: string;
    deviceId?: string | null;
  }) {
    const cleanToken = params.token.trim();
    const existing = await this.deviceTokenRepository.findOne({
      where: { token: cleanToken },
    });

    const now = new Date();
    if (existing) {
      existing.userId = params.userId;
      existing.platform = (params.platform || existing.platform || 'android').slice(0, 16);
      existing.deviceId = params.deviceId ?? existing.deviceId;
      existing.isActive = true;
      existing.lastSeenAt = now;
      await this.deviceTokenRepository.save(existing);
      return { registered: true, id: existing.id };
    }

    const created = this.deviceTokenRepository.create({
      userId: params.userId,
      token: cleanToken,
      platform: (params.platform || 'android').slice(0, 16),
      deviceId: params.deviceId || null,
      isActive: true,
      lastSeenAt: now,
    });
    const saved = await this.deviceTokenRepository.save(created);
    return { registered: true, id: saved.id };
  }

  async unregisterDeviceToken(userId: string, token?: string): Promise<void> {
    if (token) {
      await this.deviceTokenRepository.update(
        { userId, token: token.trim() },
        { isActive: false },
      );
      return;
    }
    await this.deviceTokenRepository.update({ userId }, { isActive: false });
  }

  async sendPushToUser(userId: string, payload: PushPayload): Promise<void> {
    return this.sendPushToUsers([userId], payload);
  }

  async sendPushToUsers(userIds: string[], payload: PushPayload): Promise<void> {
    const uniqueUserIds = Array.from(new Set(userIds.filter(Boolean)));
    if (uniqueUserIds.length === 0) return;

    const tokenRecords = await this.deviceTokenRepository.find({
      where: { userId: In(uniqueUserIds), isActive: true },
    });
    if (tokenRecords.length === 0) return;

    await this.sendPushToTokens(
      tokenRecords.map((r) => r.token),
      payload,
    );
  }

  async sendPushToTokens(
    rawTokens: string[],
    payload: PushPayload,
  ): Promise<{ sentCount: number; failedCount: number }> {
    const tokens = Array.from(new Set(rawTokens.map((t) => t.trim()).filter(Boolean)));
    if (tokens.length === 0) {
      return { sentCount: 0, failedCount: 0 };
    }

    const app = this.ensureFirebaseApp();
    if (!app) {
      return { sentCount: 0, failedCount: tokens.length };
    }

    const stringData: Record<string, string> = {};
    if (payload.data) {
      for (const [k, v] of Object.entries(payload.data)) {
        if (v !== undefined && v !== null) {
          stringData[k] = String(v);
        }
      }
    }

    let sentCount = 0;
    let failedCount = 0;
    const invalidTokens: string[] = [];
    const FCM_BATCH_SIZE = 500;

    for (let i = 0; i < tokens.length; i += FCM_BATCH_SIZE) {
      const batch = tokens.slice(i, i + FCM_BATCH_SIZE);
      try {
        const response = await getMessaging(app).sendEachForMulticast({
          tokens: batch,
          notification: {
            title: payload.title,
            body: payload.body,
          },
          data: stringData,
          android: {
            priority: 'high',
            notification: {
              channelId: 'civarimda_default',
              sound: 'default',
            },
          },
          apns: {
            payload: {
              aps: {
                sound: 'default',
              },
            },
          },
        });

        sentCount += response.successCount;
        failedCount += response.failureCount;

        response.responses.forEach((res, idx) => {
          const code = res.error?.code;
          if (
            !res.success &&
            (code === 'messaging/registration-token-not-registered' ||
              code === 'messaging/invalid-registration-token')
          ) {
            invalidTokens.push(batch[idx]);
          }
        });
      } catch (error) {
        failedCount += batch.length;
        this.logger.warn(`FCM push batch gönderimi başarısız: ${(error as Error).message}`);
      }
    }

    if (invalidTokens.length > 0) {
      await this.deviceTokenRepository.update(
        { token: In(invalidTokens) },
        { isActive: false },
      );
    }

    return { sentCount, failedCount };
  }
}
