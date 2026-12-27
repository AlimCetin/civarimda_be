import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as bcrypt from 'bcryptjs';
import { OAuth2Client, TokenPayload } from 'google-auth-library';
import { User } from '../entities/user.entity';
import { UserCredentials } from '../entities/user-credentials.entity';
import { SecurityAuditLog, SecurityEventType } from '../entities/security-audit-log.entity';
import { RegisterDto, LoginDto, RefreshTokenDto, GoogleLoginDto } from './dto/auth.dto';
import { AppLoggerService } from '../common/logger/logger.service';
import { RedisService } from '../common/redis/redis.service';
import { ReferralsService } from '../referrals/referrals.service';

export interface AuthRequestContext {
  ip?: string | null;
  userAgent?: string | null;
}

// Timing-attack (e-posta varlığı tahmini) engellemek için sabit maliyetli sahte bcrypt hash
const DUMMY_BCRYPT_HASH = '$2a$12$C6UzMDM.H6dfI/f/IKxGhu6S3sW5oX7oO6z6v8F3d8Z7V5v2G9C6K';

const DEFAULT_MAX_FAILED_ATTEMPTS = 5;
const DEFAULT_BASE_LOCKOUT_MINUTES = 15;
const DEFAULT_MAX_LOCKOUT_MINUTES = 60;
const DEFAULT_IP_MAX_FAILED_ATTEMPTS = 20;
const DEFAULT_IP_LOCKOUT_MINUTES = 30;
const TOKEN_VERSION_TTL_SECONDS = 7 * 24 * 60 * 60;

@Injectable()
export class AuthService {
  private readonly googleClient = new OAuth2Client();

  constructor(
    @InjectRepository(User) private userRepository: Repository<User>,
    @InjectRepository(UserCredentials) private credentialsRepository: Repository<UserCredentials>,
    @InjectRepository(SecurityAuditLog) private securityLogRepository: Repository<SecurityAuditLog>,
    private jwtService: JwtService,
    private configService: ConfigService,
    @Inject(AppLoggerService) private readonly logger: AppLoggerService,
    private readonly redisService: RedisService,
    private readonly dataSource: DataSource,
    @Optional() private readonly referralsService?: ReferralsService,
  ) {}

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private getMaxFailedAttempts(): number {
    return Math.max(3, Number(this.configService.get<number>('MAX_FAILED_LOGIN_ATTEMPTS', DEFAULT_MAX_FAILED_ATTEMPTS)) || DEFAULT_MAX_FAILED_ATTEMPTS);
  }

  private getBaseLockoutMinutes(): number {
    return Math.max(1, Number(this.configService.get<number>('LOGIN_LOCKOUT_MINUTES', DEFAULT_BASE_LOCKOUT_MINUTES)) || DEFAULT_BASE_LOCKOUT_MINUTES);
  }

  private getIpMaxFailedAttempts(): number {
    return Math.max(5, Number(this.configService.get<number>('IP_MAX_FAILED_LOGIN_ATTEMPTS', DEFAULT_IP_MAX_FAILED_ATTEMPTS)) || DEFAULT_IP_MAX_FAILED_ATTEMPTS);
  }

  private getIpLockoutMinutes(): number {
    return Math.max(5, Number(this.configService.get<number>('IP_LOCKOUT_MINUTES', DEFAULT_IP_LOCKOUT_MINUTES)) || DEFAULT_IP_LOCKOUT_MINUTES);
  }

  private sanitizeIp(ip?: string | null): string | null {
    if (!ip) return null;
    const cleaned = String(ip).split(',')[0].trim().slice(0, 100);
    return cleaned || null;
  }

  private sanitizeUserAgent(ua?: string | null): string | null {
    if (!ua) return null;
    return String(ua).trim().slice(0, 500) || null;
  }

  private async recordSecurityEvent(params: {
    eventType: SecurityEventType;
    userId?: string | null;
    email?: string | null;
    ctx?: AuthRequestContext;
    reason?: string | null;
    attemptCount?: number | null;
    metadata?: Record<string, any>;
  }) {
    try {
      const log = this.securityLogRepository.create({
        eventType: params.eventType,
        userId: params.userId || null,
        email: params.email || null,
        ipAddress: this.sanitizeIp(params.ctx?.ip),
        userAgent: this.sanitizeUserAgent(params.ctx?.userAgent),
        reason: params.reason || null,
        attemptCount: params.attemptCount ?? null,
        metadata: params.metadata || {},
      });
      await this.securityLogRepository.save(log);
    } catch (error) {
      this.logger.warn(`SecurityAuditLog yazılamadı: ${(error as Error).message}`, 'AuthService');
    }
  }

  private async trackIpFailure(ip: string | null, email: string, ctx?: AuthRequestContext): Promise<void> {
    if (!ip) return;
    const failKey = `auth:ip_fail:${ip}`;
    const lockKey = `auth:ip_lock:${ip}`;
    const attempts = await this.redisService.incr(failKey);
    if (attempts === 1) {
      await this.redisService.expire(failKey, 15 * 60);
    }
    if (attempts >= this.getIpMaxFailedAttempts()) {
      const lockMinutes = this.getIpLockoutMinutes();
      await this.redisService.set(lockKey, String(Date.now() + lockMinutes * 60 * 1000), lockMinutes * 60);
      this.logger.securityEvent('IP temporarily locked due to brute-force login attempts', {
        ip,
        email,
        attempts,
        lockMinutes,
      });
      await this.recordSecurityEvent({
        eventType: SecurityEventType.IP_RATE_LIMITED,
        email,
        ctx,
        reason: `IP ${attempts} hatalı giriş denemesi sonrası ${lockMinutes} dk kilitlendi`,
        attemptCount: attempts,
        metadata: { lockMinutes },
      });
    }
  }

  async register(dto: RegisterDto, ctx?: AuthRequestContext) {
    const emailLower = dto.email.toLowerCase().trim();

    const exists = await this.credentialsRepository.findOne({ where: { email: emailLower } });
    if (exists) throw new ConflictException('Bu e-posta adresi zaten kayıtlı.');

    const user = await this.dataSource.transaction(async (manager) => {
      const createdUser = manager.create(User, {
        fullName: dto.fullName.trim(),
      });
      await manager.save(User, createdUser);

      const credentials = manager.create(UserCredentials, {
        userId: createdUser.id,
        email: emailLower,
        password: dto.password,
        tokenVersion: 1,
        lastLoginAt: new Date(),
        lastLoginIp: this.sanitizeIp(ctx?.ip),
      });
      await manager.save(UserCredentials, credentials);
      return createdUser;
    });

    const tokens = await this.generateTokens(user.id, 1);
    const tokenHash = this.hashToken(tokens.refreshToken);

    await Promise.all([
      this.redisService.set(`refresh_token:${user.id}`, tokenHash, TOKEN_VERSION_TTL_SECONDS),
      this.redisService.set(`auth:tv:${user.id}`, '1', TOKEN_VERSION_TTL_SECONDS),
      this.credentialsRepository.update({ userId: user.id }, { refreshToken: tokenHash }),
    ]);

    // İşletme QR davet kodu ile gelen yeni kullanıcıyı referans sistemine işle (anti-fraud + 500 ödül kontrolü)
    if (dto.referralCode && this.referralsService) {
      try {
        await this.referralsService.attributeSignup({
          referredUserId: user.id,
          referralCode: dto.referralCode,
          ipAddress: this.sanitizeIp(ctx?.ip),
          deviceFingerprint: dto.deviceId || null,
        });
      } catch (err) {
        this.logger.warn(`Referans kodu işlenemedi: ${(err as Error).message}`, 'AuthService');
      }
    }

    await this.recordSecurityEvent({
      eventType: SecurityEventType.LOGIN_SUCCESS,
      userId: user.id,
      email: emailLower,
      ctx,
      reason: 'Yeni hesap kaydı ve ilk oturum',
    });

    return { ...tokens, user: this.sanitizeUser(user) };
  }

  async login(dto: LoginDto, ctx?: AuthRequestContext) {
    const emailLower = dto.email.toLowerCase().trim();
    const clientIp = this.sanitizeIp(ctx?.ip);
    const now = new Date();

    // 1. IP bazlı kaba kuvvet (brute-force) kilidi kontrolü
    if (clientIp) {
      const ipLockTtl = await this.redisService.ttl(`auth:ip_lock:${clientIp}`);
      if (ipLockTtl > 0) {
        const waitMinutes = Math.max(1, Math.ceil(ipLockTtl / 60));
        await this.recordSecurityEvent({
          eventType: SecurityEventType.IP_RATE_LIMITED,
          email: emailLower,
          ctx,
          reason: `Kilitli IP adresinden giriş denemesi (${waitMinutes} dk kaldı)`,
        });
        throw new HttpException(
          `Çok fazla başarısız giriş denemesi tespit edildi. Lütfen ${waitMinutes} dakika sonra tekrar deneyin.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    // 2. Hesap kimlik bilgilerini gizli alanlarla birlikte çek
    const credentials = await this.credentialsRepository
      .createQueryBuilder('c')
      .addSelect('c.password')
      .addSelect('c.refreshToken')
      .where('c.email = :email', { email: emailLower })
      .getOne();

    // 3. Hesap bazlı kilit (lockout) kontrolü
    const acctRedisLockTtl = await this.redisService.ttl(`auth:acct_lock:${emailLower}`);
    const dbLockedUntil = credentials?.lockedUntil ? new Date(credentials.lockedUntil) : null;
    const isDbLocked = Boolean(dbLockedUntil && dbLockedUntil > now);

    if (isDbLocked || acctRedisLockTtl > 0) {
      const remainingSeconds = isDbLocked
        ? Math.ceil((dbLockedUntil!.getTime() - now.getTime()) / 1000)
        : acctRedisLockTtl;
      const waitMinutes = Math.max(1, Math.ceil(remainingSeconds / 60));

      this.logger.securityEvent('Login attempt on locked account', {
        email: emailLower,
        ip: clientIp,
        remainingSeconds,
      });
      await this.recordSecurityEvent({
        eventType: SecurityEventType.ACCOUNT_LOCKED,
        userId: credentials?.userId || null,
        email: emailLower,
        ctx,
        reason: `Kilitli hesaba giriş denemesi (${waitMinutes} dk kaldı)`,
        attemptCount: credentials?.failedLoginAttempts ?? null,
      });
      throw new HttpException(
        `Çok fazla hatalı giriş denemesi nedeniyle hesabınız geçici olarak kilitlendi. Lütfen ${waitMinutes} dakika sonra tekrar deneyin.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // 4. Parola karşılaştırması (user yoksa sabit zamanlı sahte karşılaştırma ile timing-attack önlenir)
    let isPasswordValid = false;
    if (credentials) {
      isPasswordValid = await credentials.comparePassword(dto.password);
    } else {
      await bcrypt.compare(dto.password, DUMMY_BCRYPT_HASH);
    }

    if (!credentials || !isPasswordValid) {
      await this.trackIpFailure(clientIp, emailLower, ctx);

      if (credentials) {
        const maxAttempts = this.getMaxFailedAttempts();
        const nextAttempts = (credentials.failedLoginAttempts || 0) + 1;
        let nextLockedUntil: Date | null = null;

        if (nextAttempts >= maxAttempts) {
          // Kademeli kilit süresi: 15 dk -> 30 dk -> 60 dk (max)
          const lockMultiplier = Math.max(0, Math.floor((nextAttempts - maxAttempts) / maxAttempts));
          const lockMinutes = Math.min(
            this.getBaseLockoutMinutes() * Math.pow(2, lockMultiplier),
            DEFAULT_MAX_LOCKOUT_MINUTES,
          );
          nextLockedUntil = new Date(now.getTime() + lockMinutes * 60 * 1000);

          await this.credentialsRepository.update(
            { id: credentials.id },
            {
              failedLoginAttempts: nextAttempts,
              lastFailedLoginAt: now,
              lockedUntil: nextLockedUntil,
            },
          );
          await this.redisService.set(
            `auth:acct_lock:${emailLower}`,
            nextLockedUntil.toISOString(),
            lockMinutes * 60,
          );

          this.logger.securityEvent('Account locked after repeated failed login attempts', {
            userId: credentials.userId,
            email: emailLower,
            ip: clientIp,
            attempts: nextAttempts,
            lockMinutes,
          });
          await this.recordSecurityEvent({
            eventType: SecurityEventType.ACCOUNT_LOCKED,
            userId: credentials.userId,
            email: emailLower,
            ctx,
            reason: `${nextAttempts} hatalı deneme sonrası hesap ${lockMinutes} dk kilitlendi`,
            attemptCount: nextAttempts,
            metadata: { lockMinutes, lockedUntil: nextLockedUntil.toISOString() },
          });

          throw new HttpException(
            `Çok fazla hatalı giriş denemesi nedeniyle hesabınız ${lockMinutes} dakika süreyle kilitlendi.`,
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }

        await this.credentialsRepository.update(
          { id: credentials.id },
          {
            failedLoginAttempts: nextAttempts,
            lastFailedLoginAt: now,
          },
        );

        this.logger.securityEvent('Failed login attempt', {
          userId: credentials.userId,
          email: emailLower,
          ip: clientIp,
          reason: 'Invalid password',
          attemptCount: nextAttempts,
        });
        await this.recordSecurityEvent({
          eventType: SecurityEventType.LOGIN_FAILED,
          userId: credentials.userId,
          email: emailLower,
          ctx,
          reason: 'Hatalı şifre',
          attemptCount: nextAttempts,
          metadata: { remainingAttempts: Math.max(0, maxAttempts - nextAttempts) },
        });
      } else {
        this.logger.securityEvent('Failed login attempt', {
          email: emailLower,
          ip: clientIp,
          reason: 'User not found',
        });
        await this.recordSecurityEvent({
          eventType: SecurityEventType.LOGIN_FAILED,
          email: emailLower,
          ctx,
          reason: 'Kayıtsız e-posta ile giriş denemesi',
        });
      }

      throw new UnauthorizedException('E-posta veya şifre hatalı.');
    }

    // 5. Kullanıcı varlığı, soft-delete ve ban kontrolleri (token üretmeden önce!)
    const user = await this.userRepository.findOne({
      where: { id: credentials.userId, deletedAt: IsNull() },
    });
    if (!user) {
      await this.recordSecurityEvent({
        eventType: SecurityEventType.LOGIN_FAILED,
        userId: credentials.userId,
        email: emailLower,
        ctx,
        reason: 'Silinmiş veya bulunamayan kullanıcı',
      });
      throw new UnauthorizedException('E-posta veya şifre hatalı.');
    }

    if (user.isPermanentlyBanned) {
      await this.recordSecurityEvent({
        eventType: SecurityEventType.BANNED_LOGIN_ATTEMPT,
        userId: user.id,
        email: emailLower,
        ctx,
        reason: 'Kalıcı banlı hesap giriş denemesi',
      });
      throw new ForbiddenException('Hesabınız kalıcı olarak askıya alınmıştır.');
    }

    if (user.bannedUntil && new Date(user.bannedUntil) > now) {
      await this.recordSecurityEvent({
        eventType: SecurityEventType.BANNED_LOGIN_ATTEMPT,
        userId: user.id,
        email: emailLower,
        ctx,
        reason: `Geçici banlı hesap giriş denemesi (bitiş: ${new Date(user.bannedUntil).toISOString()})`,
      });
      throw new ForbiddenException('Hesabınız geçici olarak askıya alınmıştır.');
    }

    // 6. Başarılı giriş: hatalı sayaçları sıfırla, token üret, audit log yaz
    const tokenVersion = credentials.tokenVersion || 1;
    const tokens = await this.generateTokens(user.id, tokenVersion);
    const tokenHash = this.hashToken(tokens.refreshToken);

    await Promise.all([
      this.redisService.set(`refresh_token:${user.id}`, tokenHash, TOKEN_VERSION_TTL_SECONDS),
      this.redisService.set(`auth:tv:${user.id}`, String(tokenVersion), TOKEN_VERSION_TTL_SECONDS),
      this.redisService.del(`auth:acct_lock:${emailLower}`),
      this.credentialsRepository.update(
        { id: credentials.id },
        {
          refreshToken: tokenHash,
          failedLoginAttempts: 0,
          lockedUntil: null,
          lastLoginAt: now,
          lastLoginIp: clientIp,
        },
      ),
    ]);

    this.logger.log(`User logged in successfully: ${emailLower}`, 'AuthService');
    await this.recordSecurityEvent({
      eventType: SecurityEventType.LOGIN_SUCCESS,
      userId: user.id,
      email: emailLower,
      ctx,
      reason: 'Başarılı giriş',
    });

    return { ...tokens, user: this.sanitizeUser(user) };
  }

  private getAllowedGoogleClientIds(): string[] {
    const single = this.configService.get<string>('GOOGLE_CLIENT_ID', '');
    const multi = this.configService.get<string>('GOOGLE_CLIENT_IDS', '');
    return `${single},${multi}`
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  protected async verifyGoogleIdToken(idToken: string, allowedClientIds: string[]): Promise<TokenPayload> {
    const ticket = await this.googleClient.verifyIdToken({
      idToken,
      audience: allowedClientIds,
    });
    const payload = ticket.getPayload();
    if (!payload) {
      throw new UnauthorizedException('Google kimlik bilgisi doğrulanamadı.');
    }
    return payload;
  }

  async googleLogin(dto: GoogleLoginDto, ctx?: AuthRequestContext) {
    const allowedClientIds = this.getAllowedGoogleClientIds();
    if (allowedClientIds.length === 0) {
      throw new BadRequestException('Google ile giriş sunucuda yapılandırılmamış.');
    }

    const clientIp = this.sanitizeIp(ctx?.ip);
    const now = new Date();

    if (clientIp) {
      const ipLockTtl = await this.redisService.ttl(`auth:ip_lock:${clientIp}`);
      if (ipLockTtl > 0) {
        const waitMinutes = Math.max(1, Math.ceil(ipLockTtl / 60));
        await this.recordSecurityEvent({
          eventType: SecurityEventType.IP_RATE_LIMITED,
          ctx,
          reason: `Kilitli IP adresinden Google giriş denemesi (${waitMinutes} dk kaldı)`,
        });
        throw new HttpException(
          `Çok fazla başarısız giriş denemesi tespit edildi. Lütfen ${waitMinutes} dakika sonra tekrar deneyin.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    let payload: TokenPayload;
    try {
      payload = await this.verifyGoogleIdToken(dto.idToken, allowedClientIds);
    } catch (error) {
      await this.trackIpFailure(clientIp, 'google-oauth', ctx);
      await this.recordSecurityEvent({
        eventType: SecurityEventType.LOGIN_FAILED,
        ctx,
        reason: `Geçersiz Google ID token: ${(error as Error).message}`,
      });
      throw new UnauthorizedException('Google kimlik doğrulaması başarısız oldu.');
    }

    const googleSub = payload.sub?.trim();
    const emailLower = payload.email?.toLowerCase().trim();
    if (!googleSub || !emailLower || payload.email_verified !== true) {
      await this.recordSecurityEvent({
        eventType: SecurityEventType.LOGIN_FAILED,
        email: emailLower || null,
        ctx,
        reason: 'Google hesabında doğrulanmış e-posta bulunamadı',
      });
      throw new UnauthorizedException('Google hesabınızın e-posta adresi doğrulanmamış.');
    }

    let credentials = await this.credentialsRepository
      .createQueryBuilder('c')
      .addSelect('c.password')
      .addSelect('c.googleId')
      .addSelect('c.refreshToken')
      .where('c.googleId = :googleId OR c.email = :email', {
        googleId: googleSub,
        email: emailLower,
      })
      .getOne();

    let user: User | null = null;
    let isNewUser = false;

    if (credentials) {
      if (credentials.googleId && credentials.googleId !== googleSub) {
        await this.recordSecurityEvent({
          eventType: SecurityEventType.LOGIN_FAILED,
          userId: credentials.userId,
          email: emailLower,
          ctx,
          reason: 'Google hesap kimliği (sub) uyuşmazlığı',
        });
        throw new UnauthorizedException('Bu e-posta başka bir Google hesabı ile ilişkilendirilmiş.');
      }

      user = await this.userRepository.findOne({
        where: { id: credentials.userId, deletedAt: IsNull() },
      });

      if (!user) {
        throw new UnauthorizedException('Hesap bulunamadı veya silinmiş.');
      }

      if (user.isPermanentlyBanned) {
        await this.recordSecurityEvent({
          eventType: SecurityEventType.BANNED_LOGIN_ATTEMPT,
          userId: user.id,
          email: emailLower,
          ctx,
          reason: 'Kalıcı banlı hesap Google giriş denemesi',
        });
        throw new ForbiddenException('Hesabınız kalıcı olarak askıya alınmıştır.');
      }

      if (user.bannedUntil && new Date(user.bannedUntil) > now) {
        await this.recordSecurityEvent({
          eventType: SecurityEventType.BANNED_LOGIN_ATTEMPT,
          userId: user.id,
          email: emailLower,
          ctx,
          reason: `Geçici banlı hesap Google giriş denemesi (bitiş: ${new Date(user.bannedUntil).toISOString()})`,
        });
        throw new ForbiddenException('Hesabınız geçici olarak askıya alınmıştır.');
      }

      if (!credentials.googleId) {
        const nextProvider = credentials.password ? 'both' : 'google';
        await this.credentialsRepository.update(
          { id: credentials.id },
          { googleId: googleSub, authProvider: nextProvider },
        );
      }

      if (!user.isVerified || (!user.avatar && payload.picture)) {
        user.isVerified = true;
        if (!user.avatar && payload.picture) {
          user.avatar = payload.picture;
        }
        await this.userRepository.save(user);
      }
    } else {
      isNewUser = true;
      const fallbackName = emailLower.split('@')[0] || 'Civarımda Kullanıcısı';
      const displayName = (payload.name || '').trim().slice(0, 50) || fallbackName;

      const created = await this.dataSource.transaction(async (manager) => {
        const newUser = manager.create(User, {
          fullName: displayName,
          avatar: payload.picture || null,
          isVerified: true,
        });
        await manager.save(User, newUser);

        const newCreds = manager.create(UserCredentials, {
          userId: newUser.id,
          email: emailLower,
          password: null,
          googleId: googleSub,
          authProvider: 'google',
          tokenVersion: 1,
          lastLoginAt: now,
          lastLoginIp: clientIp,
        });
        await manager.save(UserCredentials, newCreds);
        return { newUser, newCreds };
      });

      user = created.newUser;
      credentials = created.newCreds;
    }

    const tokenVersion = credentials.tokenVersion || 1;
    const tokens = await this.generateTokens(user.id, tokenVersion);
    const tokenHash = this.hashToken(tokens.refreshToken);

    await Promise.all([
      this.redisService.set(`refresh_token:${user.id}`, tokenHash, TOKEN_VERSION_TTL_SECONDS),
      this.redisService.set(`auth:tv:${user.id}`, String(tokenVersion), TOKEN_VERSION_TTL_SECONDS),
      this.redisService.del(`auth:acct_lock:${emailLower}`),
      this.credentialsRepository.update(
        { id: credentials.id },
        {
          refreshToken: tokenHash,
          failedLoginAttempts: 0,
          lockedUntil: null,
          lastLoginAt: now,
          lastLoginIp: clientIp,
        },
      ),
    ]);

    if (isNewUser && dto.referralCode && this.referralsService) {
      try {
        await this.referralsService.attributeSignup({
          referredUserId: user.id,
          referralCode: dto.referralCode,
          ipAddress: clientIp,
          deviceFingerprint: dto.deviceId || null,
        });
      } catch (err) {
        this.logger.warn(`Google kaydı referans kodu işlenemedi: ${(err as Error).message}`, 'AuthService');
      }
    }

    await this.recordSecurityEvent({
      eventType: SecurityEventType.LOGIN_SUCCESS,
      userId: user.id,
      email: emailLower,
      ctx,
      reason: isNewUser ? 'Google ile yeni hesap kaydı ve ilk oturum' : 'Google ile başarılı giriş',
      metadata: { provider: 'google', isNewUser },
    });

    return { ...tokens, user: this.sanitizeUser(user) };
  }

  async refreshToken(dto: RefreshTokenDto, ctx?: AuthRequestContext) {
    try {
      const refreshSecret =
        this.configService.get<string>('JWT_REFRESH_SECRET') ||
        this.configService.get<string>('JWT_SECRET');

      if (!refreshSecret) {
        throw new UnauthorizedException('JWT secret not configured');
      }

      let payload: { id: string; type?: string; tv?: number };
      try {
        payload = this.jwtService.verify<{ id: string; type?: string; tv?: number }>(
          dto.refreshToken,
          { secret: refreshSecret },
        );
      } catch {
        this.logger.securityEvent('Invalid refresh token attempt', {
          reason: 'Token verification failed',
          ip: this.sanitizeIp(ctx?.ip),
        });
        await this.recordSecurityEvent({
          eventType: SecurityEventType.TOKEN_REFRESH_FAILED,
          ctx,
          reason: 'Geçersiz veya süresi dolmuş refresh token',
        });
        throw new UnauthorizedException('Geçersiz veya süresi dolmuş oturum.');
      }

      if (payload.type !== 'refresh') {
        throw new UnauthorizedException('Geçersiz token türü.');
      }

      const credentials = await this.credentialsRepository
        .createQueryBuilder('c')
        .addSelect('c.refreshToken')
        .where('c.userId = :userId', { userId: payload.id })
        .getOne();

      const user = await this.userRepository.findOne({
        where: { id: payload.id, deletedAt: IsNull() },
      });

      if (!credentials || !user || user.isPermanentlyBanned || (user.bannedUntil && new Date(user.bannedUntil) > new Date())) {
        throw new UnauthorizedException('Oturum geçersiz veya hesap askıya alınmış.');
      }

      if (payload.tv !== undefined && payload.tv !== (credentials.tokenVersion || 1)) {
        await this.recordSecurityEvent({
          eventType: SecurityEventType.TOKEN_REFRESH_FAILED,
          userId: payload.id,
          email: credentials.email,
          ctx,
          reason: 'İptal edilmiş oturum (tokenVersion uyuşmazlığı)',
        });
        throw new UnauthorizedException('Oturum sonlandırılmış. Lütfen tekrar giriş yapın.');
      }

      const incomingHash = this.hashToken(dto.refreshToken);
      const storedTokenHash = (await this.redisService.get(`refresh_token:${payload.id}`)) || credentials.refreshToken;

      if (!storedTokenHash || storedTokenHash !== incomingHash) {
        this.logger.securityEvent('Invalid refresh token attempt', {
          userId: payload.id,
          reason: storedTokenHash ? 'Refresh token mismatch' : 'Refresh token not found',
          ip: this.sanitizeIp(ctx?.ip),
        });
        await this.recordSecurityEvent({
          eventType: SecurityEventType.TOKEN_REFRESH_FAILED,
          userId: payload.id,
          email: credentials.email,
          ctx,
          reason: storedTokenHash ? 'Refresh token hash uyuşmazlığı' : 'Refresh token bulunamadı',
        });
        throw new UnauthorizedException('Oturum doğrulanamadı. Lütfen tekrar giriş yapın.');
      }

      const currentVersion = credentials.tokenVersion || 1;
      const tokens = await this.generateTokens(payload.id, currentVersion);
      const newTokenHash = this.hashToken(tokens.refreshToken);

      await Promise.all([
        this.redisService.set(`refresh_token:${payload.id}`, newTokenHash, TOKEN_VERSION_TTL_SECONDS),
        this.redisService.set(`auth:tv:${payload.id}`, String(currentVersion), TOKEN_VERSION_TTL_SECONDS),
        this.credentialsRepository.update({ userId: payload.id }, { refreshToken: newTokenHash }),
      ]);

      return tokens;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException('Oturum yenilenemedi.');
    }
  }

  private async generateTokens(userId: string, tokenVersion: number) {
    const jwtSecret = this.configService.get<string>('JWT_SECRET');
    if (!jwtSecret) {
      throw new Error('JWT_SECRET environment variable is required');
    }

    const refreshSecret = this.configService.get<string>('JWT_REFRESH_SECRET') || jwtSecret;

    const accessToken = this.jwtService.sign(
      { id: userId, type: 'access', tv: tokenVersion },
      {
        secret: jwtSecret,
        expiresIn: '1h',
      },
    );

    const refreshToken = this.jwtService.sign(
      { id: userId, type: 'refresh', tv: tokenVersion },
      {
        secret: refreshSecret,
        expiresIn: '7d',
      },
    );

    return { accessToken, refreshToken };
  }

  private sanitizeUser(user: User) {
    const obj = user.toObject ? user.toObject() : { ...user };
    delete (obj as any).password;
    return obj;
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    ctx?: AuthRequestContext,
  ) {
    const credentials = await this.credentialsRepository
      .createQueryBuilder('c')
      .addSelect('c.password')
      .where('c.userId = :userId', { userId })
      .getOne();

    if (!credentials) {
      throw new UnauthorizedException('Kullanıcı kimlik bilgileri bulunamadı.');
    }

    if (!credentials.password) {
      throw new BadRequestException('Bu hesap Google ile oluşturulmuştur. Google ile giriş yapmaya devam edebilirsiniz.');
    }

    if (!(await credentials.comparePassword(currentPassword))) {
      this.logger.securityEvent('Failed password change attempt', {
        userId: userId.toString(),
        reason: 'Invalid current password',
        ip: this.sanitizeIp(ctx?.ip),
      });
      await this.recordSecurityEvent({
        eventType: SecurityEventType.PASSWORD_CHANGE_FAILED,
        userId,
        email: credentials.email,
        ctx,
        reason: 'Mevcut şifre yanlış girildi',
      });
      throw new UnauthorizedException('Mevcut şifre hatalı.');
    }

    if (await credentials.comparePassword(newPassword)) {
      throw new BadRequestException('Yeni şifre mevcut şifre ile aynı olamaz.');
    }

    const nextVersion = (credentials.tokenVersion || 1) + 1;
    credentials.password = newPassword;
    credentials.refreshToken = null;
    credentials.tokenVersion = nextVersion;
    await this.credentialsRepository.save(credentials);

    // Şifre değiştiğinde mevcut TÜM access ve refresh token oturumlarını anında iptal et
    await Promise.all([
      this.redisService.del(`refresh_token:${userId}`),
      this.redisService.set(`auth:tv:${userId}`, String(nextVersion), TOKEN_VERSION_TTL_SECONDS),
    ]);

    this.logger.securityEvent('Password changed successfully', {
      userId: userId.toString(),
      ip: this.sanitizeIp(ctx?.ip),
    });
    await this.recordSecurityEvent({
      eventType: SecurityEventType.PASSWORD_CHANGED,
      userId,
      email: credentials.email,
      ctx,
      reason: 'Şifre değiştirildi, eski oturumlar iptal edildi',
    });

    return { message: 'Şifre başarıyla değiştirildi. Lütfen yeni şifrenizle tekrar giriş yapın.' };
  }

  async logout(userId: string, ctx?: AuthRequestContext): Promise<{ message: string }> {
    const credentials = await this.credentialsRepository.findOne({ where: { userId } });
    const nextVersion = (credentials?.tokenVersion || 1) + 1;

    await Promise.all([
      this.redisService.del(`refresh_token:${userId}`),
      this.redisService.set(`auth:tv:${userId}`, String(nextVersion), TOKEN_VERSION_TTL_SECONDS),
      this.credentialsRepository.update(
        { userId },
        { refreshToken: null, tokenVersion: nextVersion },
      ),
    ]);

    this.logger.log(`User logged out: ${userId}`, 'AuthService');
    await this.recordSecurityEvent({
      eventType: SecurityEventType.LOGOUT,
      userId,
      email: credentials?.email || null,
      ctx,
      reason: 'Kullanıcı çıkış yaptı, tüm oturum tokenları iptal edildi',
    });

    return { message: 'Logged out successfully' };
  }
}
