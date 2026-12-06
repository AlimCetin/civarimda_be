import { HttpException, HttpStatus, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AuthService } from './auth.service';
import { extractMp4DurationSeconds, MAX_SHORT_VIDEO_SECONDS } from '../common/utils/video-metadata.util';

function createFakeMp4WithDuration(durationSeconds: number): string {
  const tmpPath = path.join(os.tmpdir(), `test-mp4-${Date.now()}-${Math.random()}.mp4`);
  const timescale = 1000;
  const duration = Math.round(durationSeconds * timescale);

  // mvhd box (version 0): 8 byte header + 24 byte payload = 32 bytes
  const mvhd = Buffer.alloc(32);
  mvhd.writeUInt32BE(32, 0);
  mvhd.write('mvhd', 4, 'ascii');
  mvhd.writeUInt8(0, 8); // version 0
  mvhd.writeUInt32BE(timescale, 8 + 12);
  mvhd.writeUInt32BE(duration, 8 + 16);

  // moov box: 8 byte header + mvhd
  const moov = Buffer.alloc(8 + mvhd.length);
  moov.writeUInt32BE(moov.length, 0);
  moov.write('moov', 4, 'ascii');
  mvhd.copy(moov, 8);

  fs.writeFileSync(tmpPath, moov);
  return tmpPath;
}

describe('Faz 1 Security & Video Metadata Verification', () => {
  describe('extractMp4DurationSeconds', () => {
    it('extracts valid duration <= 30s accurately', () => {
      const file = createFakeMp4WithDuration(18.5);
      try {
        const sec = extractMp4DurationSeconds(file);
        expect(sec).toBeCloseTo(18.5, 1);
        expect(sec!).toBeLessThanOrEqual(MAX_SHORT_VIDEO_SECONDS);
      } finally {
        fs.unlinkSync(file);
      }
    });

    it('detects videos exceeding 30s limit', () => {
      const file = createFakeMp4WithDuration(45);
      try {
        const sec = extractMp4DurationSeconds(file);
        expect(sec).toBeCloseTo(45, 1);
        expect(sec!).toBeGreaterThan(MAX_SHORT_VIDEO_SECONDS);
      } finally {
        fs.unlinkSync(file);
      }
    });
  });

  describe('AuthService brute-force lockout & session revocation', () => {
    const createMockService = () => {
      const store = new Map<string, { val: string; exp?: number }>();
      const redisService: any = {
        get: jest.fn(async (k: string) => store.get(k)?.val ?? null),
        set: jest.fn(async (k: string, v: string, ttl?: number) => {
          store.set(k, { val: v, exp: ttl ? Date.now() + ttl * 1000 : undefined });
        }),
        del: jest.fn(async (k: string) => {
          store.delete(k);
        }),
        incr: jest.fn(async (k: string) => {
          const cur = parseInt(store.get(k)?.val || '0', 10) + 1;
          store.set(k, { val: String(cur), exp: store.get(k)?.exp });
          return cur;
        }),
        expire: jest.fn(async (k: string, sec: number) => {
          const cur = store.get(k);
          if (cur) cur.exp = Date.now() + sec * 1000;
        }),
        ttl: jest.fn(async (k: string) => {
          const cur = store.get(k);
          if (!cur?.exp) return -2;
          return Math.ceil((cur.exp - Date.now()) / 1000);
        }),
      };

      const credRecord: any = {
        id: 'cred-1',
        userId: 'user-1',
        email: 'test@civarimda.com.tr',
        password: 'hashed',
        failedLoginAttempts: 0,
        lockedUntil: null,
        tokenVersion: 1,
        comparePassword: jest.fn(async (p: string) => p === 'CorrectPass1!'),
      };

      const userRecord: any = {
        id: 'user-1',
        fullName: 'Test User',
        isPermanentlyBanned: false,
        bannedUntil: null,
        deletedAt: null,
        toObject: () => ({ id: 'user-1', fullName: 'Test User' }),
      };

      const credentialsRepo: any = {
        createQueryBuilder: jest.fn(() => ({
          addSelect: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          getOne: jest.fn(async () => credRecord),
        })),
        findOne: jest.fn(async () => credRecord),
        update: jest.fn(async (_where: any, patch: any) => {
          Object.assign(credRecord, patch);
        }),
      };

      const userRepo: any = {
        findOne: jest.fn(async () => userRecord),
      };

      const securityLogRepo: any = {
        create: jest.fn((x: any) => x),
        save: jest.fn(async (x: any) => x),
      };

      const jwtService: any = {
        sign: jest.fn((payload: any) => `jwt:${payload.type}:v${payload.tv}`),
      };

      const configService: any = {
        get: jest.fn((key: string, def?: any) => {
          if (key === 'JWT_SECRET') return 'super-secure-jwt-secret-key-at-least-32-chars';
          return def;
        }),
      };

      const logger: any = {
        log: jest.fn(),
        warn: jest.fn(),
        securityEvent: jest.fn(),
      };

      const service = new AuthService(
        userRepo,
        credentialsRepo,
        securityLogRepo,
        jwtService,
        configService,
        logger,
        redisService,
        {} as any,
      );

      return { service, credRecord, userRecord, redisService, securityLogRepo };
    };

    it('locks account with HTTP 429 on 5th consecutive failed login attempt', async () => {
      const { service, credRecord, securityLogRepo } = createMockService();

      for (let i = 1; i <= 4; i++) {
        await expect(
          service.login({ email: 'test@civarimda.com.tr', password: 'WrongPassword1!' }, { ip: '1.2.3.4' }),
        ).rejects.toThrow(UnauthorizedException);
        expect(credRecord.failedLoginAttempts).toBe(i);
      }

      // 5. hatalı denemede kilitlenmeli (429 Too Many Requests)
      await expect(
        service.login({ email: 'test@civarimda.com.tr', password: 'WrongPassword1!' }, { ip: '1.2.3.4' }),
      ).rejects.toThrow(HttpException);

      try {
        await service.login({ email: 'test@civarimda.com.tr', password: 'CorrectPass1!' }, { ip: '1.2.3.4' });
        fail('Locked account should reject even correct password');
      } catch (err: any) {
        expect(err.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      }

      expect(credRecord.lockedUntil).toBeInstanceOf(Date);
      expect(securityLogRepo.save).toHaveBeenCalled();
    });

    it('blocks banned user during login before issuing tokens', async () => {
      const { service, userRecord } = createMockService();
      userRecord.isPermanentlyBanned = true;

      await expect(
        service.login({ email: 'test@civarimda.com.tr', password: 'CorrectPass1!' }, { ip: '1.2.3.4' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('increments tokenVersion and revokes refresh token on logout', async () => {
      const { service, credRecord, redisService } = createMockService();
      await service.logout('user-1', { ip: '1.2.3.4' });

      expect(credRecord.tokenVersion).toBe(2);
      expect(credRecord.refreshToken).toBeNull();
      expect(redisService.del).toHaveBeenCalledWith('refresh_token:user-1');
      expect(redisService.set).toHaveBeenCalledWith('auth:tv:user-1', '2', expect.any(Number));
    });
  });
});
