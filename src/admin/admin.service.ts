import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, IsNull, MoreThan } from 'typeorm';
import { User } from '../entities/user.entity';
import { UserCredentials } from '../entities/user-credentials.entity';
import { ActivityLog, ActivityType } from '../entities/activity-log.entity';
import { SecurityAuditLog, SecurityEventType } from '../entities/security-audit-log.entity';
import { Post } from '../entities/post.entity';
import { DeviceToken } from '../entities/device-token.entity';
import { PushCampaign } from '../entities/push-campaign.entity';
import { BanUserDto } from './dto/ban-user.dto';
import { ChangeRoleDto } from './dto/change-role.dto';
import { PreviewPushDto, SendPushDto } from './dto/send-push.dto';
import { isValidId } from '../common/utils/id.util';
import { RedisService } from '../common/redis/redis.service';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class AdminService {
  constructor(
    @InjectRepository(User) private userRepository: Repository<User>,
    @InjectRepository(UserCredentials) private credentialsRepository: Repository<UserCredentials>,
    @InjectRepository(ActivityLog) private activityLogRepository: Repository<ActivityLog>,
    @InjectRepository(SecurityAuditLog) private securityLogRepository: Repository<SecurityAuditLog>,
    @InjectRepository(Post) private postRepository: Repository<Post>,
    @InjectRepository(DeviceToken) private deviceTokenRepository: Repository<DeviceToken>,
    @InjectRepository(PushCampaign) private pushCampaignRepository: Repository<PushCampaign>,
    private readonly redisService: RedisService,
    @Optional() private readonly storageService?: StorageService,
    @Optional() private readonly notificationsService?: NotificationsService,
  ) {}

  async getDashboardStatistics() {
    const totalUsers = await this.userRepository.count({ where: { deletedAt: IsNull() } });

    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const newUsersToday = await this.userRepository.count({
      where: {
        createdAt: MoreThan(oneDayAgo),
        deletedAt: IsNull(),
      },
    });

    const newUsersThisWeek = await this.userRepository.count({
      where: {
        createdAt: MoreThan(oneWeekAgo),
        deletedAt: IsNull(),
      },
    });

    const bannedUsers = await this.userRepository
      .createQueryBuilder('u')
      .where('u.deletedAt IS NULL')
      .andWhere('(u.isPermanentlyBanned = true OR u.bannedUntil > :now)', { now: new Date() })
      .getCount();

    const warnedUsers = await this.userRepository.count({
      where: {
        warningCount: MoreThan(0),
        deletedAt: IsNull(),
      },
    });

    return {
      totalUsers,
      newUsersToday,
      newUsersThisWeek,
      bannedUsers,
      warnedUsers,
    };
  }

  async getUsers(
    page: number = 1,
    limit: number = 20,
    search?: string,
    role?: string,
    isBanned?: boolean,
  ) {
    const skip = (page - 1) * limit;
    const maxLimit = Math.min(limit, 100);

    const query = this.userRepository.createQueryBuilder('u').where('u.deletedAt IS NULL');

    if (search) {
      query.andWhere('u.fullName ILIKE :search', { search: `%${search}%` });
    }
    if (role) {
      query.andWhere('u.role = :role', { role });
    }
    if (isBanned !== undefined) {
      if (isBanned) {
        query.andWhere('(u.isPermanentlyBanned = true OR u.bannedUntil > :now)', { now: new Date() });
      } else {
        query.andWhere('u.isPermanentlyBanned = false AND (u.bannedUntil IS NULL OR u.bannedUntil <= :now)', {
          now: new Date(),
        });
      }
    }

    const [users, total] = await query
      .orderBy('u.createdAt', 'DESC')
      .skip(skip)
      .take(maxLimit)
      .getManyAndCount();

    const userIds = users.map((u) => u.id);
    const credMap = new Map<string, UserCredentials>();
    if (userIds.length > 0) {
      const creds = await this.credentialsRepository.find({
        where: { userId: In(userIds) },
      });
      creds.forEach((c) => credMap.set(c.userId, c));
    }

    const now = new Date();
    return {
      users: users.map((user) => {
        const cred = credMap.get(user.id);
        const isLocked = Boolean(cred?.lockedUntil && new Date(cred.lockedUntil) > now);
        return {
          id: user.id,
          _id: user.id,
          email: cred?.email || null,
          fullName: user.fullName,
          avatar: user.avatar,
          bio: user.bio,
          role: user.role || 'user',
          warningCount: user.warningCount || 0,
          bannedUntil: user.bannedUntil || null,
          isPermanentlyBanned: user.isPermanentlyBanned || false,
          failedLoginAttempts: cred?.failedLoginAttempts || 0,
          lockedUntil: cred?.lockedUntil || null,
          isLocked,
          lastLoginAt: cred?.lastLoginAt || null,
          isBusiness: user.isBusiness || false,
          businessName: user.businessName || null,
          businessCategory: user.businessCategory || null,
          businessPhone: user.businessPhone || null,
          businessCity: user.businessCity || null,
          businessVerified: user.businessVerified || false,
          followerCount: user.followers?.length || 0,
          followingCount: user.following?.length || 0,
          isVerified: user.isVerified || false,
          createdAt: user.createdAt,
        };
      }),
      total,
      pagination: {
        page,
        limit: maxLimit,
        total,
        hasMore: skip + users.length < total,
      },
    };
  }

  async getUserById(userId: string) {
    if (!isValidId(userId)) {
      throw new BadRequestException('Invalid user ID format');
    }

    const user = await this.userRepository.findOne({
      where: { id: userId, deletedAt: IsNull() },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const postCount = await this.postRepository.count({
      where: { userId, deletedAt: IsNull() },
    });

    const cred = await this.credentialsRepository.findOne({ where: { userId } });
    const now = new Date();
    const isLocked = Boolean(cred?.lockedUntil && new Date(cred.lockedUntil) > now);

    const activityLogs = await this.activityLogRepository.find({
      where: { targetUserId: userId },
      order: { createdAt: 'DESC' },
      take: 10,
    });

    const adminIds = Array.from(new Set(activityLogs.map((l) => l.adminId).filter(Boolean)));
    let adminMap = new Map<string, User>();
    if (adminIds.length > 0) {
      const admins = await this.userRepository.find({
        where: { id: In(adminIds) },
        select: ['id', 'fullName', 'avatar'],
      });
      adminMap = new Map(admins.map((a) => [a.id, a]));
    }

    return {
      id: user.id,
      _id: user.id,
      email: cred?.email || null,
      fullName: user.fullName,
      avatar: user.avatar,
      bio: user.bio,
      role: user.role || 'user',
      warningCount: user.warningCount || 0,
      bannedUntil: user.bannedUntil || null,
      isPermanentlyBanned: user.isPermanentlyBanned || false,
      failedLoginAttempts: cred?.failedLoginAttempts || 0,
      lockedUntil: cred?.lockedUntil || null,
      isLocked,
      lastLoginAt: cred?.lastLoginAt || null,
      isBusiness: user.isBusiness || false,
      businessName: user.businessName || null,
      businessCategory: user.businessCategory || null,
      businessPhone: user.businessPhone || null,
      businessCity: user.businessCity || null,
      businessAddress: user.businessAddress || null,
      businessVerified: user.businessVerified || false,
      followerCount: user.followers?.length || 0,
      followingCount: user.following?.length || 0,
      postCount,
      isVerified: user.isVerified || false,
      activityLogs: activityLogs.map((log) => {
        const admin = adminMap.get(log.adminId);
        return {
          id: log.id,
          adminId: log.adminId,
          activityType: log.activityType,
          targetUserId: log.targetUserId,
          targetPostId: log.targetPostId,
          description: log.description,
          metadata: log.metadata,
          admin: admin
            ? {
                id: admin.id,
                fullName: admin.fullName,
                avatar: admin.avatar,
              }
            : null,
          createdAt: log.createdAt,
        };
      }),
      createdAt: user.createdAt,
    };
  }

  async banUser(targetUserId: string, adminId: string, banUserDto: BanUserDto) {
    if (!isValidId(targetUserId)) {
      throw new BadRequestException('Invalid user ID format');
    }

    const targetUser = await this.userRepository.findOne({
      where: { id: targetUserId, deletedAt: IsNull() },
    });
    if (!targetUser) {
      throw new NotFoundException('User not found');
    }

    const admin = await this.userRepository.findOne({
      where: { id: adminId },
    });
    if (!admin) {
      throw new NotFoundException('Admin not found');
    }

    if (targetUser.role === 'admin' || targetUser.role === 'super_admin') {
      if (admin.role !== 'super_admin') {
        throw new ForbiddenException('Cannot ban admin users');
      }
    }

    if (banUserDto.isPermanent) {
      targetUser.isPermanentlyBanned = true;
      targetUser.bannedUntil = null;
    } else if (banUserDto.bannedUntil) {
      targetUser.isPermanentlyBanned = false;
      targetUser.bannedUntil = new Date(banUserDto.bannedUntil);
    } else {
      throw new BadRequestException('Either isPermanent or bannedUntil must be provided');
    }

    await this.userRepository.save(targetUser);

    // Banlanan kullanıcının tüm aktif oturumlarını anında iptal et
    const cred = await this.credentialsRepository.findOne({ where: { userId: targetUserId } });
    const nextVersion = (cred?.tokenVersion || 1) + 1;
    await Promise.all([
      this.redisService.del(`refresh_token:${targetUserId}`),
      this.redisService.set(`auth:tv:${targetUserId}`, String(nextVersion), 7 * 24 * 60 * 60),
      this.credentialsRepository.update(
        { userId: targetUserId },
        { refreshToken: null, tokenVersion: nextVersion },
      ),
    ]);

    const log = this.activityLogRepository.create({
      adminId,
      activityType: ActivityType.USER_BANNED,
      targetUserId,
      description: `User banned${banUserDto.isPermanent ? ' permanently' : ` until ${banUserDto.bannedUntil}`}`,
      metadata: {
        isPermanent: banUserDto.isPermanent,
        bannedUntil: banUserDto.bannedUntil,
        reason: banUserDto.reason,
      },
    });
    await this.activityLogRepository.save(log);

    return targetUser;
  }

  async unbanUser(targetUserId: string, adminId: string) {
    if (!isValidId(targetUserId)) {
      throw new BadRequestException('Invalid user ID format');
    }

    const targetUser = await this.userRepository.findOne({
      where: { id: targetUserId, deletedAt: IsNull() },
    });
    if (!targetUser) {
      throw new NotFoundException('User not found');
    }

    targetUser.isPermanentlyBanned = false;
    targetUser.bannedUntil = null;
    await this.userRepository.save(targetUser);

    // Banlanan kullanıcının tüm aktif oturumlarını anında iptal et
    const cred = await this.credentialsRepository.findOne({ where: { userId: targetUserId } });
    const nextVersion = (cred?.tokenVersion || 1) + 1;
    await Promise.all([
      this.redisService.del(`refresh_token:${targetUserId}`),
      this.redisService.set(`auth:tv:${targetUserId}`, String(nextVersion), 7 * 24 * 60 * 60),
      this.credentialsRepository.update(
        { userId: targetUserId },
        { refreshToken: null, tokenVersion: nextVersion },
      ),
    ]);

    const log = this.activityLogRepository.create({
      adminId,
      activityType: ActivityType.USER_UNBANNED,
      targetUserId,
      description: 'User unbanned',
    });
    await this.activityLogRepository.save(log);

    return targetUser;
  }

  async unlockUser(targetUserId: string, adminId: string) {
    if (!isValidId(targetUserId)) {
      throw new BadRequestException('Invalid user ID format');
    }

    const cred = await this.credentialsRepository.findOne({ where: { userId: targetUserId } });
    if (!cred) {
      throw new NotFoundException('User credentials not found');
    }

    await Promise.all([
      this.credentialsRepository.update(
        { id: cred.id },
        { failedLoginAttempts: 0, lockedUntil: null },
      ),
      this.redisService.del(`auth:acct_lock:${cred.email.toLowerCase().trim()}`),
    ]);

    await Promise.all([
      this.activityLogRepository.save(
        this.activityLogRepository.create({
          adminId,
          activityType: ActivityType.USER_UNLOCKED,
          targetUserId,
          description: 'Kullanıcının hatalı giriş kilidi admin tarafından kaldırıldı',
        }),
      ),
      this.securityLogRepository.save(
        this.securityLogRepository.create({
          eventType: SecurityEventType.ACCOUNT_UNLOCKED,
          userId: targetUserId,
          email: cred.email,
          reason: `Admin (${adminId}) tarafından kilit açıldı`,
          metadata: { adminId },
        }),
      ),
    ]);

    return { success: true, message: 'Hesap kilidi kaldırıldı.' };
  }

  async warnUser(targetUserId: string, adminId: string, reason?: string) {
    if (!isValidId(targetUserId)) {
      throw new BadRequestException('Invalid user ID format');
    }

    const targetUser = await this.userRepository.findOne({
      where: { id: targetUserId, deletedAt: IsNull() },
    });
    if (!targetUser) {
      throw new NotFoundException('User not found');
    }

    targetUser.warningCount = (targetUser.warningCount || 0) + 1;
    await this.userRepository.save(targetUser);

    // Banlanan kullanıcının tüm aktif oturumlarını anında iptal et
    const cred = await this.credentialsRepository.findOne({ where: { userId: targetUserId } });
    const nextVersion = (cred?.tokenVersion || 1) + 1;
    await Promise.all([
      this.redisService.del(`refresh_token:${targetUserId}`),
      this.redisService.set(`auth:tv:${targetUserId}`, String(nextVersion), 7 * 24 * 60 * 60),
      this.credentialsRepository.update(
        { userId: targetUserId },
        { refreshToken: null, tokenVersion: nextVersion },
      ),
    ]);

    const log = this.activityLogRepository.create({
      adminId,
      activityType: ActivityType.USER_WARNED,
      targetUserId,
      description: `User warned (Total warnings: ${targetUser.warningCount})`,
      metadata: {
        warningCount: targetUser.warningCount,
        reason,
      },
    });
    await this.activityLogRepository.save(log);

    return targetUser;
  }

  async changeUserRole(targetUserId: string, adminId: string, changeRoleDto: ChangeRoleDto) {
    if (!isValidId(targetUserId)) {
      throw new BadRequestException('Invalid user ID format');
    }

    const targetUser = await this.userRepository.findOne({
      where: { id: targetUserId, deletedAt: IsNull() },
    });
    if (!targetUser) {
      throw new NotFoundException('User not found');
    }

    const admin = await this.userRepository.findOne({
      where: { id: adminId },
    });
    if (!admin) {
      throw new NotFoundException('Admin not found');
    }

    if (
      (changeRoleDto.role === 'admin' || changeRoleDto.role === 'super_admin') &&
      admin.role !== 'super_admin'
    ) {
      throw new ForbiddenException('Only super admin can assign admin roles');
    }

    if (
      admin.role === 'moderator' &&
      (changeRoleDto.role === 'moderator' || changeRoleDto.role === 'admin' || changeRoleDto.role === 'super_admin')
    ) {
      throw new ForbiddenException('Moderators cannot assign moderator, admin, or super_admin roles');
    }

    const oldRole = targetUser.role;
    targetUser.role = changeRoleDto.role;
    await this.userRepository.save(targetUser);

    // Banlanan kullanıcının tüm aktif oturumlarını anında iptal et
    const cred = await this.credentialsRepository.findOne({ where: { userId: targetUserId } });
    const nextVersion = (cred?.tokenVersion || 1) + 1;
    await Promise.all([
      this.redisService.del(`refresh_token:${targetUserId}`),
      this.redisService.set(`auth:tv:${targetUserId}`, String(nextVersion), 7 * 24 * 60 * 60),
      this.credentialsRepository.update(
        { userId: targetUserId },
        { refreshToken: null, tokenVersion: nextVersion },
      ),
    ]);

    const log = this.activityLogRepository.create({
      adminId,
      activityType: ActivityType.ROLE_CHANGED,
      targetUserId,
      description: `User role changed from ${oldRole} to ${changeRoleDto.role}`,
      metadata: {
        oldRole,
        newRole: changeRoleDto.role,
      },
    });
    await this.activityLogRepository.save(log);

    return targetUser;
  }

  async deletePost(postId: string, adminId: string, reason?: string) {
    if (!isValidId(postId)) {
      throw new BadRequestException('Invalid post ID format');
    }

    const post = await this.postRepository.findOne({
      where: { id: postId, deletedAt: IsNull() },
    });
    if (!post) {
      throw new NotFoundException('Post not found');
    }

    post.deletedAt = new Date();
    await this.postRepository.save(post);

    if (this.storageService) {
      await Promise.all([
        this.storageService.deleteStoredMediaByUrl(post.image).catch(() => {}),
        this.storageService.deleteStoredMediaByUrl(post.video).catch(() => {}),
      ]);
    }

    const log = this.activityLogRepository.create({
      adminId,
      activityType: ActivityType.POST_DELETED,
      targetPostId: postId,
      targetUserId: post.userId,
      description: 'Post deleted by admin',
      metadata: { reason },
    });
    await this.activityLogRepository.save(log);

    return { success: true };
  }

  async getActivityLogs(
    page: number = 1,
    limit: number = 20,
    adminId?: string,
    activityType?: ActivityType,
  ) {
    const skip = (page - 1) * limit;
    const maxLimit = Math.min(limit, 100);

    const query = this.activityLogRepository.createQueryBuilder('log');

    if (adminId) query.andWhere('log.adminId = :adminId', { adminId });
    if (activityType) {
      const normalizedType = String(activityType).toLowerCase().trim();
      const aliasMap: Record<string, string> = {
        ban_user: ActivityType.USER_BANNED,
        unban_user: ActivityType.USER_UNBANNED,
        warn_user: ActivityType.USER_WARNED,
        unlock_user: ActivityType.USER_UNLOCKED,
        change_role: ActivityType.ROLE_CHANGED,
        delete_post: ActivityType.POST_DELETED,
        resolve_report: ActivityType.REPORT_RESOLVED,
        create_ad: ActivityType.AD_CREATED,
        update_ad: ActivityType.AD_UPDATED,
        delete_ad: ActivityType.AD_DELETED,
      };
      const resolvedType = aliasMap[normalizedType] || normalizedType;
      query.andWhere('log.activityType = :activityType', { activityType: resolvedType });
    }

    const [logs, total] = await query
      .orderBy('log.createdAt', 'DESC')
      .skip(skip)
      .take(maxLimit)
      .getManyAndCount();

    const relatedUserIds = Array.from(
      new Set(
        [
          ...logs.map((l) => l.adminId),
          ...logs.map((l) => l.targetUserId).filter(Boolean),
        ] as string[],
      ),
    );

    let userMap = new Map<string, User>();
    if (relatedUserIds.length > 0) {
      const users = await this.userRepository.find({
        where: { id: In(relatedUserIds) },
        select: ['id', 'fullName', 'avatar', 'role'],
      });
      userMap = new Map(users.map((u) => [u.id, u]));
    }

    return {
      logs: logs.map((log) => {
        const admin = userMap.get(log.adminId);
        const targetUser = log.targetUserId ? userMap.get(log.targetUserId) : null;

        return {
          id: log.id,
          _id: log.id,
          adminId: log.adminId,
          activityType: log.activityType,
          targetUserId: log.targetUserId,
          targetPostId: log.targetPostId,
          description: log.description,
          metadata: log.metadata,
          admin: admin
            ? {
                id: admin.id,
                _id: admin.id,
                fullName: admin.fullName,
                avatar: admin.avatar,
                role: admin.role,
              }
            : null,
          targetUser: targetUser
            ? {
                id: targetUser.id,
                _id: targetUser.id,
                fullName: targetUser.fullName,
                avatar: targetUser.avatar,
              }
            : null,
          createdAt: log.createdAt,
        };
      }),
      total,
      pagination: {
        page,
        limit: maxLimit,
        total,
        hasMore: skip + logs.length < total,
      },
    };
  }

  async getSecurityLogs(
    page: number = 1,
    limit: number = 30,
    eventType?: SecurityEventType,
    email?: string,
    ipAddress?: string,
  ) {
    const skip = (page - 1) * limit;
    const maxLimit = Math.min(limit, 100);

    const query = this.securityLogRepository.createQueryBuilder('s');
    if (eventType) {
      query.andWhere('s.eventType = :eventType', { eventType });
    }
    if (email) {
      query.andWhere('s.email ILIKE :email', { email: `%${email.trim()}%` });
    }
    if (ipAddress) {
      query.andWhere('s.ipAddress ILIKE :ip', { ip: `%${ipAddress.trim()}%` });
    }

    const [logs, total] = await query
      .orderBy('s.createdAt', 'DESC')
      .skip(skip)
      .take(maxLimit)
      .getManyAndCount();

    const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const now = new Date();

    const [failedLast24h, lockoutsLast24h, activeLockedAccounts] = await Promise.all([
      this.securityLogRepository.count({
        where: {
          eventType: SecurityEventType.LOGIN_FAILED,
          createdAt: MoreThan(last24h),
        },
      }),
      this.securityLogRepository.count({
        where: {
          eventType: SecurityEventType.ACCOUNT_LOCKED,
          createdAt: MoreThan(last24h),
        },
      }),
      this.credentialsRepository.count({
        where: {
          lockedUntil: MoreThan(now),
        },
      }),
    ]);

    return {
      logs,
      total,
      summary: {
        failedLast24h,
        lockoutsLast24h,
        activeLockedAccounts,
      },
      pagination: {
        page,
        limit: maxLimit,
        total,
        hasMore: skip + logs.length < total,
      },
    };
  }

  private async resolvePushTargets(dto: PreviewPushDto): Promise<{
    tokens: string[];
    targetUsersCount: number;
    resolvedUserId: string | null;
    resolvedEmail: string | null;
  }> {
    if (dto.audience === 'single_user') {
      const input = (dto.targetEmail || '').trim();
      if (!input) {
        throw new BadRequestException('Tekil gönderim için e-posta veya kullanıcı ID giriniz.');
      }

      let targetUserId: string | null = null;
      let resolvedEmail: string | null = null;

      if (input.includes('@')) {
        const cred = await this.credentialsRepository
          .createQueryBuilder('c')
          .where('LOWER(c.email) = :email', { email: input.toLowerCase() })
          .getOne();
        if (cred) {
          targetUserId = cred.userId;
          resolvedEmail = cred.email;
        }
      } else if (isValidId(input)) {
        const u = await this.userRepository.findOne({ where: { id: input, deletedAt: IsNull() } });
        if (u) {
          targetUserId = u.id;
        }
      }

      if (!targetUserId) {
        return { tokens: [], targetUsersCount: 0, resolvedUserId: null, resolvedEmail: input };
      }

      const tokenRecords = await this.deviceTokenRepository.find({
        where: { userId: targetUserId, isActive: true },
      });
      return {
        tokens: tokenRecords.map((t) => t.token),
        targetUsersCount: 1,
        resolvedUserId: targetUserId,
        resolvedEmail,
      };
    }

    const userQb = this.userRepository
      .createQueryBuilder('u')
      .select(['u.id'])
      .where('u.deletedAt IS NULL')
      .andWhere('u.isPermanentlyBanned = false');

    if (dto.audience === 'business') {
      userQb.andWhere('u.isBusiness = true');
    } else if (dto.audience === 'individual') {
      userQb.andWhere('u.isBusiness = false');
    } else if (dto.audience === 'city') {
      const city = (dto.targetCity || '').trim();
      if (!city) {
        throw new BadRequestException('Şehir bazlı gönderim için şehir adı giriniz.');
      }
      userQb.andWhere('LOWER(u.businessCity) = :city', { city: city.toLowerCase() });
    }

    const users = await userQb.getMany();
    const userIds = users.map((u) => u.id);
    if (userIds.length === 0) {
      return { tokens: [], targetUsersCount: 0, resolvedUserId: null, resolvedEmail: null };
    }

    const tokenRecords = await this.deviceTokenRepository.find({
      where: { userId: In(userIds), isActive: true },
    });

    return {
      tokens: tokenRecords.map((t) => t.token),
      targetUsersCount: userIds.length,
      resolvedUserId: null,
      resolvedEmail: null,
    };
  }

  async getAdminPushStats() {
    const [activeDevicesCount, androidDevicesCount, iosDevicesCount, totalCampaigns, lastCampaign] =
      await Promise.all([
        this.deviceTokenRepository.count({ where: { isActive: true } }),
        this.deviceTokenRepository.count({ where: { isActive: true, platform: 'android' } }),
        this.deviceTokenRepository.count({ where: { isActive: true, platform: 'ios' } }),
        this.pushCampaignRepository.count(),
        this.pushCampaignRepository.find({
          order: { createdAt: 'DESC' },
          take: 1,
        }),
      ]);

    const cityRows = await this.userRepository
      .createQueryBuilder('u')
      .select('DISTINCT u.businessCity', 'city')
      .where('u.deletedAt IS NULL')
      .andWhere('u.businessCity IS NOT NULL')
      .andWhere("TRIM(u.businessCity) <> ''")
      .orderBy('u.businessCity', 'ASC')
      .getRawMany<{ city: string }>();

    return {
      activeDevicesCount,
      androidDevicesCount,
      iosDevicesCount,
      totalCampaigns,
      lastSentAt: lastCampaign[0]?.createdAt || null,
      availableCities: cityRows.map((r) => r.city),
    };
  }

  async previewAdminPushCount(dto: PreviewPushDto) {
    const { tokens, targetUsersCount } = await this.resolvePushTargets(dto);
    return {
      targetUsersCount,
      targetTokensCount: tokens.length,
    };
  }

  async sendAdminPush(dto: SendPushDto, adminUser: User) {
    const title = dto.title.trim();
    const body = dto.body.trim();
    const targetScreen = dto.targetScreen || 'home';

    const { tokens, resolvedUserId, resolvedEmail } = await this.resolvePushTargets(dto);
    const { sentCount, failedCount } = this.notificationsService
      ? await this.notificationsService.sendPushToTokens(tokens, {
          title,
          body,
          data: {
            type: 'admin_broadcast',
            screen: targetScreen,
          },
        })
      : { sentCount: 0, failedCount: tokens.length };

    const campaign = this.pushCampaignRepository.create({
      title,
      body,
      audience: dto.audience,
      targetCity: dto.audience === 'city' ? dto.targetCity?.trim() || null : null,
      targetUserId: resolvedUserId,
      targetEmail: dto.audience === 'single_user' ? resolvedEmail : null,
      targetScreen,
      totalTargetTokens: tokens.length,
      sentCount,
      failedCount,
      sentByAdminId: adminUser.id,
      sentByAdminName: adminUser.fullName || 'Admin',
    });
    const saved = await this.pushCampaignRepository.save(campaign);

    await this.activityLogRepository.save(
      this.activityLogRepository.create({
        adminId: adminUser.id,
        activityType: ActivityType.PUSH_SENT,
        targetUserId: resolvedUserId,
        description: `Admin push bildirimi gönderildi: "${title}" (${sentCount}/${tokens.length} cihaz)`,
        metadata: {
          campaignId: saved.id,
          audience: dto.audience,
          targetCity: saved.targetCity,
          targetScreen,
          sentCount,
          failedCount,
        },
      }),
    );

    return saved;
  }

  async getAdminPushHistory(page: number = 1, limit: number = 20) {
    const safePage = Math.max(page, 1);
    const maxLimit = Math.min(Math.max(limit, 1), 50);
    const skip = (safePage - 1) * maxLimit;

    const [campaigns, total] = await this.pushCampaignRepository.findAndCount({
      order: { createdAt: 'DESC' },
      skip,
      take: maxLimit,
    });

    return {
      campaigns,
      total,
      pagination: {
        page: safePage,
        limit: maxLimit,
        total,
        hasMore: skip + campaigns.length < total,
      },
    };
  }
}
