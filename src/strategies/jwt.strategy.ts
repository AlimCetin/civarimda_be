import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { User } from '../entities/user.entity';
import { UserCredentials } from '../entities/user-credentials.entity';
import { RedisService } from '../common/redis/redis.service';

interface JwtPayload {
  id: string;
  type?: 'access' | 'refresh';
  tv?: number;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    @InjectRepository(User) private userRepository: Repository<User>,
    @InjectRepository(UserCredentials) private credentialsRepository: Repository<UserCredentials>,
    private readonly redisService: RedisService,
    private configService: ConfigService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey:
        configService.get<string>('JWT_SECRET') ||
        (() => {
          throw new Error('JWT_SECRET environment variable is required');
        })(),
    });
  }

  async validate(payload: JwtPayload) {
    // Yalnızca access token kabul edilir
    if (payload.type !== 'access') {
      throw new UnauthorizedException('Geçersiz erişim token türü.');
    }

    // Oturum iptali (logout / şifre değişikliği / ban sonrası anlık tokenVersion doğrulaması)
    const cachedVersionRaw = await this.redisService.get(`auth:tv:${payload.id}`);
    let currentVersion: number | null = cachedVersionRaw ? parseInt(cachedVersionRaw, 10) : null;

    if (currentVersion === null || Number.isNaN(currentVersion)) {
      const creds = await this.credentialsRepository.findOne({
        where: { userId: payload.id },
        select: ['tokenVersion'],
      });
      if (creds) {
        currentVersion = creds.tokenVersion || 1;
        await this.redisService.set(`auth:tv:${payload.id}`, String(currentVersion), 7 * 24 * 60 * 60);
      }
    }

    if (
      currentVersion !== null &&
      ((payload.tv === undefined && currentVersion > 1) ||
        (payload.tv !== undefined && payload.tv !== currentVersion))
    ) {
      throw new UnauthorizedException('Oturum sonlandırılmış. Lütfen tekrar giriş yapın.');
    }

    const user = await this.userRepository.findOne({
      where: { id: payload.id, deletedAt: IsNull() },
    });
    if (!user) throw new UnauthorizedException();

    if (user.isPermanentlyBanned) {
      throw new UnauthorizedException('Hesabınız kalıcı olarak askıya alınmıştır.');
    }
    if (user.bannedUntil && new Date(user.bannedUntil) > new Date()) {
      throw new UnauthorizedException('Hesabınız geçici olarak askıya alınmıştır.');
    }

    return user;
  }
}
