import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { DataSource, In, IsNull, MoreThan, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { Confession, ConfessionStatus } from '../entities/confession.entity';
import { ConfessionComment } from '../entities/confession-comment.entity';
import { User } from '../entities/user.entity';
import { SecurityAuditLog, SecurityEventType } from '../entities/security-audit-log.entity';
import { ActivityLog, ActivityType } from '../entities/activity-log.entity';
import {
  Report,
  ReportPriority,
  ReportReason,
  ReportStatus,
  ReportType,
} from '../entities/report.entity';
import { CreateConfessionDto } from './dto/confession.dto';
import { validateConfessionContent } from './confession-content-filter.util';
import { applyHaversineGeoFilter } from '../common/utils/geo.util';
import { getMutuallyBlockedUserIds } from '../common/utils/block.util';
import { isValidId } from '../common/utils/id.util';

export const CONFESSION_DAILY_LIMIT = 3;
export const CONFESSION_AUTO_HIDE_REPORTS = 3;

@Injectable()
export class ConfessionsService {
  constructor(
    @InjectRepository(Confession) private readonly confessionRepo: Repository<Confession>,
    @InjectRepository(ConfessionComment) private readonly commentRepo: Repository<ConfessionComment>,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    @InjectRepository(Report) private readonly reportRepo: Repository<Report>,
    private readonly configService: ConfigService,
    private readonly dataSource: DataSource,
    @Optional() @InjectRepository(SecurityAuditLog) private readonly securityLogRepo?: Repository<SecurityAuditLog>,
    @Optional() @InjectRepository(ActivityLog) private readonly activityLogRepo?: Repository<ActivityLog>,
  ) {}

  private async assertConfessionNotLocked(userId: string): Promise<void> {
    const user = await this.userRepo.findOne({
      where: { id: userId, deletedAt: IsNull() },
      select: ['id', 'confessionLockedUntil', 'confessionStrikeCount'],
    });
    if (!user?.confessionLockedUntil) return;

    const now = new Date();
    const lockedUntil = new Date(user.confessionLockedUntil);
    if (lockedUntil > now) {
      const remainingMinutes = Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 60000));
      const remainingText =
        remainingMinutes >= 60
          ? `${Math.ceil(remainingMinutes / 60)} saat`
          : `${remainingMinutes} dakika`;
      throw new ForbiddenException(
        `Küfür/hakaret ihlali nedeniyle itiraf paylaşımınız ${remainingText} süreyle geçici olarak kapatılmıştır.`,
      );
    }
  }

  private async handleContentViolation(
    userId: string,
    filterCheck: { valid: boolean; reason?: string; violationType?: string },
  ): Promise<never> {
    if (filterCheck.violationType !== 'profanity') {
      throw new BadRequestException(filterCheck.reason);
    }

    const user = await this.userRepo.findOne({
      where: { id: userId, deletedAt: IsNull() },
    });
    if (!user) {
      throw new BadRequestException(filterCheck.reason);
    }

    const nextStrike = (user.confessionStrikeCount || 0) + 1;
    user.confessionStrikeCount = nextStrike;

    if (nextStrike === 1) {
      await this.userRepo.save(user);
      await this.securityLogRepo
        ?.save(
          this.securityLogRepo.create({
            eventType: SecurityEventType.LOGIN_FAILED,
            userId,
            reason: 'İtiraf küfür/hakaret uyarısı (1/2)',
            attemptCount: nextStrike,
            metadata: { module: 'confessions', action: 'warning' },
          }),
        )
        .catch(() => {});
      throw new BadRequestException(
        'Uyarı (1/2): İtirafınızda küfür/hakaret tespit edildi. Tekrarında itiraf paylaşımınız 24 saat süreyle kapatılacaktır.',
      );
    }

    const lockHours = nextStrike === 2 ? 24 : nextStrike === 3 ? 72 : 168;
    const lockedUntil = new Date(Date.now() + lockHours * 60 * 60 * 1000);
    user.confessionLockedUntil = lockedUntil;
    await this.userRepo.save(user);

    await this.securityLogRepo
      ?.save(
        this.securityLogRepo.create({
          eventType: SecurityEventType.ACCOUNT_LOCKED,
          userId,
          reason: `Tekrarlayan küfür/hakaret nedeniyle itiraf ${lockHours} saat kapatıldı`,
          attemptCount: nextStrike,
          metadata: {
            module: 'confessions',
            action: 'confession_locked',
            lockHours,
            lockedUntil: lockedUntil.toISOString(),
          },
        }),
      )
      .catch(() => {});

    throw new ForbiddenException(
      `Tekrarlayan küfür/hakaret ihlali nedeniyle itiraf paylaşımınız ${lockHours} saat süreyle kapatılmıştır.`,
    );
  }

  private hashAuthor(userId: string): string {
    const secret = this.configService.get<string>('JWT_SECRET', 'civarimda-anon-salt');
    return crypto.createHmac('sha256', secret).update(`confession:${userId}`).digest('hex').slice(0, 24);
  }

  private buildInitials(fullName?: string): string {
    if (!fullName || !fullName.trim()) return 'AN';
    const parts = fullName.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}.${parts[parts.length - 1][0]}.`.toUpperCase();
  }

  /**
   * Gerçek anonimlik: `userId` ve `reportedBy` istemciye ASLA sızdırılmaz; yalnızca `isMine` döner.
   */
  private formatConfession(confession: Confession, currentUserId?: string | null, distanceKm?: number | null) {
    const likes = confession.likes || [];
    return {
      id: confession.id,
      _id: confession.id,
      text: confession.text,
      city: confession.city,
      distance: distanceKm ?? null,
      likeCount: likes.length,
      commentCount: confession.commentCount || 0,
      isLiked: currentUserId ? likes.includes(currentUserId) : false,
      isMine: Boolean(currentUserId && confession.userId === currentUserId),
      status: confession.status,
      createdAt: confession.createdAt,
    };
  }

  async getRulesAndQuota(userId: string) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const usedToday = await this.confessionRepo.count({
      where: {
        userId,
        createdAt: MoreThan(since),
      },
    });
    return {
      dailyLimit: CONFESSION_DAILY_LIMIT,
      usedToday,
      remainingToday: Math.max(0, CONFESSION_DAILY_LIMIT - usedToday),
      autoHideReportThreshold: CONFESSION_AUTO_HIDE_REPORTS,
      rules: [
        'İtiraflar yalnızca bulunduğunuz şehir/bölge kapsamında paylaşılır.',
        `Günde en fazla ${CONFESSION_DAILY_LIMIT} itiraf paylaşabilirsiniz.`,
        'Telefon numarası, e-posta, kimlik numarası, bağlantı veya @kullanıcı adı (ifşa) paylaşılamaz.',
        'Hakaret, küfür ve nefret söylemi içeren metinler otomatik olarak engellenir.',
        `${CONFESSION_AUTO_HIDE_REPORTS} farklı kullanıcı tarafından şikayet edilen itiraflar otomatik gizlenir ve moderatör incelemesine alınır.`,
      ],
    };
  }

  async findAll(
    currentUserId: string,
    city?: string,
    lat?: number,
    lng?: number,
    radiusKm?: number,
    page: number = 1,
    limit: number = 20,
  ) {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const skip = (Math.max(page, 1) - 1) * safeLimit;
    const blockedSet = await getMutuallyBlockedUserIds(this.userRepo, currentUserId);

    const qb = this.confessionRepo
      .createQueryBuilder('c')
      .where('c.deletedAt IS NULL')
      .andWhere('c.isHidden = false')
      .andWhere('c.status = :active', { active: ConfessionStatus.ACTIVE });

    const { hasCoords, hasRadius } = applyHaversineGeoFilter(qb, 'c', lat, lng, radiusKm);

    if (city && city.trim() && !hasRadius) {
      const cleanCity = city.split('-')[0].trim();
      qb.andWhere('(c.city ILIKE :city OR c.city ILIKE :cleanCity)', {
        city: `%${city.trim()}%`,
        cleanCity: `%${cleanCity}%`,
      });
    }

    if (blockedSet.size > 0) {
      qb.andWhere('c.userId NOT IN (:...blockedIds)', {
        blockedIds: Array.from(blockedSet),
      });
    }

    if (hasCoords) {
      qb.addOrderBy('c.createdAt', 'DESC').skip(skip).take(safeLimit);
      const rawAndEntities = await qb.getRawAndEntities();
      return rawAndEntities.entities.map((c, idx) => {
        const rawDist = rawAndEntities.raw[idx]?.distance;
        const parsedDist =
          rawDist !== null && rawDist !== undefined
            ? Math.round(Number(rawDist) * 10) / 10
            : null;
        return this.formatConfession(c, currentUserId, parsedDist);
      });
    }

    const items = await qb
      .orderBy('c.createdAt', 'DESC')
      .skip(skip)
      .take(safeLimit)
      .getMany();

    return items.map((c) => this.formatConfession(c, currentUserId));
  }

  async findMyConfessions(userId: string, page: number = 1, limit: number = 20) {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const skip = (Math.max(page, 1) - 1) * safeLimit;

    const items = await this.confessionRepo.find({
      where: { userId, deletedAt: IsNull() },
      order: { createdAt: 'DESC' },
      skip,
      take: safeLimit,
    });

    return items.map((c) => this.formatConfession(c, userId));
  }

  async findOne(id: string, currentUserId: string) {
    if (!isValidId(id)) {
      throw new BadRequestException('Geçersiz itiraf kimliği.');
    }
    const confession = await this.confessionRepo.findOne({
      where: { id, deletedAt: IsNull() },
    });
    if (!confession) {
      throw new NotFoundException('İtiraf bulunamadı.');
    }
    if (confession.isHidden && confession.userId !== currentUserId) {
      throw new NotFoundException('İtiraf bulunamadı.');
    }

    if (confession.userId !== currentUserId) {
      const blockedSet = await getMutuallyBlockedUserIds(this.userRepo, currentUserId);
      if (blockedSet.has(confession.userId)) {
        throw new ForbiddenException('Bu içeriğe erişim yetkiniz yok.');
      }
    }

    return this.formatConfession(confession, currentUserId);
  }

  async create(userId: string, dto: CreateConfessionDto) {
    await this.assertConfessionNotLocked(userId);

    const filterCheck = validateConfessionContent(dto.text);
    if (!filterCheck.valid) {
      await this.handleContentViolation(userId, filterCheck);
    }

    // Günlük limit kontrolü (son 24 saatte en fazla 3 itiraf)
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const usedToday = await this.confessionRepo.count({
      where: {
        userId,
        createdAt: MoreThan(since),
      },
    });

    if (usedToday >= CONFESSION_DAILY_LIMIT) {
      throw new HttpException(
        `Günde en fazla ${CONFESSION_DAILY_LIMIT} itiraf paylaşabilirsiniz. Lütfen yarın tekrar deneyin.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const entity = this.confessionRepo.create({
      userId,
      authorHash: this.hashAuthor(userId),
      text: dto.text.trim(),
      city: dto.city.trim(),
      latitude: dto.latitude ?? null,
      longitude: dto.longitude ?? null,
      likes: [],
      commentCount: 0,
      reportCount: 0,
      reportedBy: [],
      status: ConfessionStatus.ACTIVE,
      isHidden: false,
    });

    const saved = await this.confessionRepo.save(entity);
    return this.formatConfession(saved, userId);
  }

  async toggleLike(id: string, userId: string) {
    if (!isValidId(id)) throw new BadRequestException('Geçersiz itiraf kimliği.');
    const confession = await this.confessionRepo.findOne({
      where: { id, deletedAt: IsNull(), isHidden: false },
    });
    if (!confession) throw new NotFoundException('İtiraf bulunamadı.');

    const likes = confession.likes || [];
    const idx = likes.indexOf(userId);
    let isLiked = false;
    if (idx > -1) {
      likes.splice(idx, 1);
    } else {
      likes.push(userId);
      isLiked = true;
    }

    confession.likes = likes;
    await this.confessionRepo.save(confession);
    return { isLiked, likeCount: likes.length };
  }

  async getComments(id: string, currentUserId: string, page: number = 1, limit: number = 20) {
    if (!isValidId(id)) throw new BadRequestException('Geçersiz itiraf kimliği.');
    await this.findOne(id, currentUserId);

    const blockedSet = await getMutuallyBlockedUserIds(this.userRepo, currentUserId);
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const skip = (Math.max(page, 1) - 1) * safeLimit;

    const qb = this.commentRepo
      .createQueryBuilder('cm')
      .where('cm.confessionId = :id', { id })
      .andWhere('cm.deletedAt IS NULL');

    if (blockedSet.size > 0) {
      qb.andWhere('cm.userId NOT IN (:...blockedIds)', {
        blockedIds: Array.from(blockedSet),
      });
    }

    const comments = await qb
      .orderBy('cm.createdAt', 'ASC')
      .skip(skip)
      .take(safeLimit)
      .getMany();

    return comments.map((cm) => ({
      id: cm.id,
      _id: cm.id,
      text: cm.text,
      userInitials: cm.userInitials,
      isMine: cm.userId === currentUserId,
      createdAt: cm.createdAt,
    }));
  }

  async addComment(id: string, userId: string, text: string) {
    if (!isValidId(id)) throw new BadRequestException('Geçersiz itiraf kimliği.');
    await this.assertConfessionNotLocked(userId);

    const filterCheck = validateConfessionContent(`${text} ..........`);
    // Yorumlar için PII ve küfür denetimi (min 2 karakter kuralı DTO'da)
    if (!filterCheck.valid && !filterCheck.reason?.includes('en az 10')) {
      await this.handleContentViolation(userId, filterCheck);
    }

    const confession = await this.confessionRepo.findOne({
      where: { id, deletedAt: IsNull(), isHidden: false },
    });
    if (!confession) throw new NotFoundException('İtiraf bulunamadı.');

    const user = await this.userRepo.findOne({
      where: { id: userId },
      select: ['id', 'fullName'],
    });

    const comment = this.commentRepo.create({
      confessionId: id,
      userId,
      userInitials: this.buildInitials(user?.fullName),
      text: text.trim(),
    });
    const saved = await this.commentRepo.save(comment);

    confession.commentCount = (confession.commentCount || 0) + 1;
    await this.confessionRepo.save(confession);

    return {
      id: saved.id,
      _id: saved.id,
      text: saved.text,
      userInitials: saved.userInitials,
      isMine: true,
      createdAt: saved.createdAt,
    };
  }

  /**
   * 3 farklı şikayet geldiğinde itiraf otomatik gizlenir ve moderasyon kuyruğuna düşer.
   */
  async reportConfession(id: string, reporterId: string, reasonText?: string) {
    if (!isValidId(id)) throw new BadRequestException('Geçersiz itiraf kimliği.');

    return this.dataSource.transaction(async (manager) => {
      const confession = await manager.findOne(Confession, {
        where: { id, deletedAt: IsNull() },
        lock: { mode: 'pessimistic_write' },
      });
      if (!confession) throw new NotFoundException('İtiraf bulunamadı.');

      if (confession.userId === reporterId) {
        throw new BadRequestException('Kendi itirafınızı şikayet edemezsiniz.');
      }

      const reportedBy = confession.reportedBy || [];
      if (reportedBy.includes(reporterId)) {
        return {
          success: true,
          alreadyReported: true,
          autoHidden: confession.isHidden,
          message: 'Bu itirafı daha önce şikayet ettiniz.',
        };
      }

      reportedBy.push(reporterId);
      confession.reportedBy = reportedBy;
      confession.reportCount = reportedBy.length;

      let autoHidden = false;
      if (confession.reportCount >= CONFESSION_AUTO_HIDE_REPORTS) {
        confession.status = ConfessionStatus.HIDDEN_BY_REPORTS;
        confession.isHidden = true;
        autoHidden = true;
      }

      await manager.save(Confession, confession);

      // Admin şikayet merkezinde de görünmesi için Report kaydı oluştur/güncelle
      const existingReport = await manager.findOne(Report, {
        where: { reportedId: id, type: ReportType.CONFESSION },
      });
      if (existingReport) {
        existingReport.reportCount = confession.reportCount;
        if (autoHidden) existingReport.priority = ReportPriority.HIGH;
        await manager.save(Report, existingReport);
      } else {
        await manager.save(
          Report,
          manager.create(Report, {
            reporterId,
            reportedId: id,
            type: ReportType.CONFESSION,
            reason: ReportReason.INAPPROPRIATE_CONTENT,
            description: reasonText || 'Anonim itiraf şikayeti',
            status: ReportStatus.PENDING,
            priority: autoHidden ? ReportPriority.HIGH : ReportPriority.MEDIUM,
            reportCount: confession.reportCount,
          }),
        );
      }

      return {
        success: true,
        alreadyReported: false,
        autoHidden,
        reportCount: confession.reportCount,
        message: autoHidden
          ? 'Şikayetiniz alındı. İtiraf incelemeye alınarak geçici olarak gizlendi.'
          : 'Şikayetiniz alındı ve incelenecektir.',
      };
    });
  }

  /**
   * Yazarın kimliğini istemciye ifşa etmeden sunucu tarafında anonim yazarı engeller.
   */
  async blockConfessionAuthor(id: string, currentUserId: string) {
    if (!isValidId(id)) throw new BadRequestException('Geçersiz itiraf kimliği.');

    const confession = await this.confessionRepo.findOne({
      where: { id, deletedAt: IsNull() },
      select: ['id', 'userId'],
    });
    if (!confession) throw new NotFoundException('İtiraf bulunamadı.');
    if (confession.userId === currentUserId) {
      throw new BadRequestException('Kendinizi engelleyemezsiniz.');
    }

    const user = await this.userRepo.findOne({
      where: { id: currentUserId, deletedAt: IsNull() },
    });
    if (!user) throw new NotFoundException('Kullanıcı bulunamadı.');

    if (!user.blockedUsers?.includes(confession.userId)) {
      user.blockedUsers = [...(user.blockedUsers || []), confession.userId];
      await this.userRepo.save(user);
    }

    return { success: true, message: 'Bu itirafın yazarı engellendi.' };
  }

  async deleteConfession(id: string, userId: string, userRole: string) {
    if (!isValidId(id)) throw new BadRequestException('Geçersiz itiraf kimliği.');
    const confession = await this.confessionRepo.findOne({
      where: { id, deletedAt: IsNull() },
    });
    if (!confession) throw new NotFoundException('İtiraf bulunamadı.');

    const canDelete =
      confession.userId === userId || ['admin', 'super_admin', 'moderator'].includes(userRole);
    if (!canDelete) {
      throw new ForbiddenException('Bu itirafı silme yetkiniz yok.');
    }

    confession.deletedAt = new Date();
    confession.isHidden = true;
    confession.status = ConfessionStatus.REMOVED;
    await this.confessionRepo.save(confession);
    return { success: true };
  }

  async getAllForAdmin(status?: ConfessionStatus, city?: string, page: number = 1, limit: number = 25) {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const skip = (Math.max(page, 1) - 1) * safeLimit;

    const qb = this.confessionRepo
      .createQueryBuilder('c')
      .where('c.deletedAt IS NULL');

    if (status) qb.andWhere('c.status = :status', { status });
    if (city && city.trim()) qb.andWhere('c.city ILIKE :city', { city: `%${city.trim()}%` });

    const [items, total] = await qb
      .orderBy('c.reportCount', 'DESC')
      .addOrderBy('c.createdAt', 'DESC')
      .skip(skip)
      .take(safeLimit)
      .getManyAndCount();

    const authorIds = Array.from(new Set(items.map((c) => c.userId).filter(Boolean)));
    const authors =
      authorIds.length > 0
        ? await this.userRepo.find({
            where: { id: In(authorIds) },
            select: [
              'id',
              'fullName',
              'isPermanentlyBanned',
              'bannedUntil',
              'confessionStrikeCount',
              'confessionLockedUntil',
            ],
          })
        : [];
    const authorMap = new Map(authors.map((a) => [a.id, a]));

    const violators = await this.userRepo
      .createQueryBuilder('u')
      .select([
        'u.id',
        'u.fullName',
        'u.isPermanentlyBanned',
        'u.bannedUntil',
        'u.confessionStrikeCount',
        'u.confessionLockedUntil',
      ])
      .where('u.deletedAt IS NULL')
      .andWhere('(u.confessionStrikeCount > 0 OR u.confessionLockedUntil IS NOT NULL)')
      .orderBy('u.confessionStrikeCount', 'DESC')
      .take(30)
      .getMany();

    return {
      items: items.map((c) => {
        const author = authorMap.get(c.userId);
        return {
          id: c.id,
          text: c.text,
          city: c.city,
          authorHash: c.authorHash,
          author: author
            ? {
                id: author.id,
                fullName: author.fullName,
                isPermanentlyBanned: Boolean(author.isPermanentlyBanned),
                bannedUntil: author.bannedUntil,
                confessionStrikeCount: author.confessionStrikeCount || 0,
                confessionLockedUntil: author.confessionLockedUntil,
              }
            : null,
          likeCount: c.likes?.length || 0,
          commentCount: c.commentCount || 0,
          reportCount: c.reportCount || 0,
          status: c.status,
          isHidden: c.isHidden,
          createdAt: c.createdAt,
        };
      }),
      violators: violators.map((v) => ({
        id: v.id,
        fullName: v.fullName,
        isPermanentlyBanned: Boolean(v.isPermanentlyBanned),
        bannedUntil: v.bannedUntil,
        confessionStrikeCount: v.confessionStrikeCount || 0,
        confessionLockedUntil: v.confessionLockedUntil,
      })),
      total,
      pagination: {
        page,
        limit: safeLimit,
        total,
        hasMore: skip + items.length < total,
      },
    };
  }

  async moderateAuthorAdmin(params: {
    confessionId?: string;
    targetUserId?: string;
    action: 'confession_lock' | 'confession_unlock' | 'account_ban' | 'account_unban';
    durationHours?: number;
    reason?: string;
    adminId: string;
  }) {
    let userId = params.targetUserId;
    if (!userId && params.confessionId) {
      if (!isValidId(params.confessionId)) {
        throw new BadRequestException('Geçersiz itiraf kimliği.');
      }
      const confession = await this.confessionRepo.findOne({
        where: { id: params.confessionId },
        select: ['id', 'userId'],
      });
      if (!confession) {
        throw new NotFoundException('İtiraf bulunamadı.');
      }
      userId = confession.userId;
    }

    if (!userId || !isValidId(userId)) {
      throw new BadRequestException('Geçersiz kullanıcı kimliği.');
    }

    const user = await this.userRepo.findOne({
      where: { id: userId, deletedAt: IsNull() },
    });
    if (!user) {
      throw new NotFoundException('Kullanıcı bulunamadı.');
    }

    const hours = Math.max(1, Math.min(Number(params.durationHours || 24), 24 * 365));
    const reason = params.reason?.trim() || 'İtiraf moderasyonu';

    if (params.action === 'confession_lock') {
      user.confessionLockedUntil = new Date(Date.now() + hours * 60 * 60 * 1000);
    } else if (params.action === 'confession_unlock') {
      user.confessionLockedUntil = null;
      user.confessionStrikeCount = 0;
    } else if (params.action === 'account_ban') {
      user.isPermanentlyBanned = true;
    } else if (params.action === 'account_unban') {
      user.isPermanentlyBanned = false;
      user.bannedUntil = null;
    }

    await this.userRepo.save(user);

    await this.activityLogRepo
      ?.save(
        this.activityLogRepo.create({
          adminId: params.adminId,
          activityType:
            params.action === 'account_ban'
              ? ActivityType.USER_BANNED
              : params.action === 'account_unban'
                ? ActivityType.USER_UNBANNED
                : ActivityType.USER_WARNED,
          targetUserId: user.id,
          description: `${user.fullName} için itiraf moderasyon işlemi (${params.action}): ${reason}`,
          metadata: { action: params.action, durationHours: hours, reason },
        }),
      )
      .catch(() => {});

    return {
      success: true,
      userId: user.id,
      confessionStrikeCount: user.confessionStrikeCount || 0,
      confessionLockedUntil: user.confessionLockedUntil,
      isPermanentlyBanned: Boolean(user.isPermanentlyBanned),
    };
  }

  async updateStatusAdmin(id: string, status: ConfessionStatus) {
    if (!isValidId(id)) throw new BadRequestException('Geçersiz itiraf kimliği.');
    const confession = await this.confessionRepo.findOne({ where: { id } });
    if (!confession) throw new NotFoundException('İtiraf bulunamadı.');

    confession.status = status;
    confession.isHidden = status !== ConfessionStatus.ACTIVE;
    if (status === ConfessionStatus.ACTIVE) {
      confession.deletedAt = null;
    }
    await this.confessionRepo.save(confession);
    return { success: true, status: confession.status, isHidden: confession.isHidden };
  }
}
