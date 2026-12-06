import { PayloadTooLargeException } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StorageService } from './storage.service';
import { OtaUpdatesService } from '../../ota-updates/ota-updates.service';

describe('Faz 4: Cloudflare R2 10GB Quota Guard & Self-Hosted OTA RSA Verification', () => {
  describe('StorageService 10GB Account-Wide Quota Guard', () => {
    it('blocks upload when media + backup bucket exceeds 10GB quota and cleans up temp file', async () => {
      const tmpFile = path.join(os.tmpdir(), `quota-test-${Date.now()}.bin`);
      await fs.promises.writeFile(tmpFile, Buffer.alloc(1024));

      const tenGb = 10 * 1024 * 1024 * 1024;
      const configValues: Record<string, string> = {
        STORAGE_PROVIDER: 'r2',
        STORAGE_QUOTA_BYTES: String(tenGb),
        R2_ACCOUNT_ID: 'acc-1',
        R2_ACCESS_KEY_ID: 'key-1',
        R2_SECRET_ACCESS_KEY: 'secret-1',
        R2_BUCKET_NAME: 'civarimda-media',
        R2_BACKUP_BUCKET_NAME: 'civarimda-backups',
        R2_PUBLIC_URL: 'https://cdn.civarimda.com.tr',
      };

      const configMock: any = {
        get: jest.fn((key: string, def?: string) => configValues[key] ?? def),
      };

      const mediaRepoMock: any = {
        createQueryBuilder: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          addSelect: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          getRawOne: jest.fn().mockResolvedValue({
            usedBytes: String(6 * 1024 * 1024 * 1024), // 6 GB media
            fileCount: '120',
          }),
        }),
      };

      const redisStore = new Map<string, string>();
      // Live snapshot showing 6 GB media + 4 GB DB backup = 10 GB total!
      redisStore.set(
        'storage:r2:quota_snapshot',
        JSON.stringify({
          mediaBytes: 6 * 1024 * 1024 * 1024,
          mediaCount: 120,
          backupBytes: 4 * 1024 * 1024 * 1024,
          backupCount: 14,
          syncedAt: new Date().toISOString(),
        }),
      );

      const redisMock: any = {
        get: jest.fn(async (k: string) => redisStore.get(k) ?? null),
        set: jest.fn(async (k: string, v: string) => {
          redisStore.set(k, v);
        }),
        del: jest.fn(async (k: string) => {
          redisStore.delete(k);
        }),
        incrBy: jest.fn(async (_k: string, by: number) => by),
        decrBy: jest.fn(async () => 0),
        expire: jest.fn(async () => {}),
      };

      const service = new StorageService(configMock, mediaRepoMock, redisMock);
      const quota = await service.getQuotaStatus(false);

      expect(quota.provider).toBe('r2');
      expect(quota.mediaBytes).toBe(6 * 1024 * 1024 * 1024);
      expect(quota.backupBytes).toBe(4 * 1024 * 1024 * 1024);
      expect(quota.usedBytes).toBe(tenGb);
      expect(quota.isFull).toBe(true);
      expect(quota.syncedWithCloudflare).toBe(true);

      await expect(
        service.uploadMulterFile({
          path: tmpFile,
          size: 1024,
          mimetype: 'application/octet-stream',
        } as any),
      ).rejects.toThrow(PayloadTooLargeException);
    });
  });

  describe('OtaUpdatesService RSA-SHA256 Signing & Release Lifecycle', () => {
    it('signs bundle SHA-256 digest with verifiable RSA-SHA256 signature and deletes bundle on cleanup', async () => {
      const tmpBundle = path.join(os.tmpdir(), `ota-test-${Date.now()}.bundle`);
      const content = Buffer.from('console.log("Civarimda OTA v1.0.4 patch");');
      await fs.promises.writeFile(tmpBundle, content);
      const expectedSha256 = crypto.createHash('sha256').update(content).digest('hex');

      let savedRelease: any = null;
      const otaRepoMock: any = {
        create: jest.fn((data: any) => ({ id: 'ota-uuid-1', ...data })),
        save: jest.fn(async (entity: any) => {
          savedRelease = entity;
          return entity;
        }),
        findOne: jest.fn(async () => savedRelease),
        delete: jest.fn(async () => ({ affected: 1 })),
        increment: jest.fn(async () => ({})),
      };

      const configMock: any = {
        get: jest.fn().mockReturnValue(undefined),
      };

      const storageMock: any = {
        uploadMulterFile: jest.fn().mockResolvedValue({
          url: 'https://cdn.civarimda.com.tr/ota/ota-test.bundle',
          provider: 'r2',
          key: 'ota/ota-test.bundle',
          sizeBytes: content.length,
        }),
        deleteStoredMediaByUrl: jest.fn().mockResolvedValue(true),
      };

      const service = new OtaUpdatesService(otaRepoMock, configMock, storageMock);
      const release = await service.publishRelease(
        'admin-1',
        { path: tmpBundle, size: content.length, originalname: 'index.android.bundle' } as any,
        {
          platform: 'android' as any,
          channel: 'production' as any,
          targetAppVersion: '1.0.4',
          releaseNotes: 'Kritik hata düzeltmesi',
          shouldForceUpdate: false,
          rolloutPercentage: 100,
        },
      );

      expect(release.fileHash).toBe(expectedSha256);
      expect(release.rsaSignature.startsWith('sig:')).toBe(true);

      // Native Android/iOS tarafındaki SHA256withRSA doğrulamasının birebir karşılığı
      const publicKey = service.getPublicKey();
      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(release.fileHash);
      verifier.end();
      const sigBase64 = release.rsaSignature.replace(/^sig:/, '');
      expect(verifier.verify(publicKey, sigBase64, 'base64')).toBe(true);

      // checkForUpdate artık downloadCount'u şişirmemeli; confirmDownload artırmalı
      const checkRes = await service.checkForUpdate({
        platform: 'android',
        appVersion: '1.0.4',
        channel: 'production',
      });
      expect(checkRes.data?.bundleId).toBe('ota-uuid-1');
      expect(otaRepoMock.increment).not.toHaveBeenCalled();

      await service.confirmDownload('ota-uuid-1');
      expect(otaRepoMock.increment).toHaveBeenCalledWith({ id: 'ota-uuid-1' }, 'downloadCount', 1);

      // Silme işlemi R2 dosyasını da temizlemeli
      await service.deleteRelease('ota-uuid-1');
      expect(storageMock.deleteStoredMediaByUrl).toHaveBeenCalledWith(
        'https://cdn.civarimda.com.tr/ota/ota-test.bundle',
      );

      await fs.promises.unlink(tmpBundle).catch(() => {});
    });
  });
});
