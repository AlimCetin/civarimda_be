import { Injectable, Logger, Optional, PayloadTooLargeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { StoredMedia } from '../../entities/stored-media.entity';
import { RedisService } from '../redis/redis.service';

export interface StoredMediaResult {
  url: string;
  provider: 'local' | 'r2';
  key: string;
  sizeBytes: number;
}

export interface StorageQuotaStatus {
  provider: 'local' | 'r2';
  usedBytes: number;
  mediaBytes: number;
  backupBytes: number;
  quotaBytes: number;
  remainingBytes: number;
  usagePercent: number;
  fileCount: number;
  usedFormatted: string;
  mediaFormatted: string;
  backupFormatted: string;
  quotaFormatted: string;
  remainingFormatted: string;
  isWarning: boolean;
  isFull: boolean;
  syncedWithCloudflare: boolean;
  lastSyncedAt: string | null;
}

interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  backupBucketName: string | null;
  publicUrl: string;
}

interface R2SyncSnapshot {
  mediaBytes: number;
  mediaCount: number;
  backupBytes: number;
  backupCount: number;
  syncedAt: string;
}

// Varsayılan Cloudflare R2 ücretsiz depolama kotası: 10 GB (hesap genelinde tüm bucketlar dahil)
const DEFAULT_STORAGE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024;
const R2_SNAPSHOT_CACHE_KEY = 'storage:r2:quota_snapshot';
const R2_INFLIGHT_KEY = 'storage:r2:inflight_bytes';
const R2_SNAPSHOT_TTL_SECONDS = 300; // 5 dakika
const QUOTA_ADVISORY_LOCK_KEY = 77410092;

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private localInflightBytes = 0;

  constructor(
    private readonly configService: ConfigService,
    @InjectRepository(StoredMedia)
    private readonly mediaRepo: Repository<StoredMedia>,
    @Optional() private readonly redisService?: RedisService,
    @Optional() private readonly dataSource?: DataSource,
  ) {}

  private getR2Config(): R2Config | null {
    const accountId = this.configService.get<string>('R2_ACCOUNT_ID')?.trim();
    const accessKeyId = this.configService.get<string>('R2_ACCESS_KEY_ID')?.trim();
    const secretAccessKey = this.configService.get<string>('R2_SECRET_ACCESS_KEY')?.trim();
    const bucketName = this.configService.get<string>('R2_BUCKET_NAME')?.trim();
    const publicUrl = this.configService.get<string>('R2_PUBLIC_URL')?.trim();
    const backupBucketName =
      this.configService.get<string>('R2_BACKUP_BUCKET_NAME')?.trim() || null;

    if (!accountId || !accessKeyId || !secretAccessKey || !bucketName || !publicUrl) {
      return null;
    }

    return {
      accountId,
      accessKeyId,
      secretAccessKey,
      bucketName,
      backupBucketName: backupBucketName && backupBucketName !== bucketName ? backupBucketName : null,
      publicUrl,
    };
  }

  private getActiveProviderName(): 'local' | 'r2' {
    const provider = this.configService.get<string>('STORAGE_PROVIDER', 'local').toLowerCase();
    if (provider !== 'r2') return 'local';
    return this.getR2Config() ? 'r2' : 'local';
  }

  private getQuotaLimitBytes(): number {
    const raw = Number(
      this.configService.get<string>('STORAGE_QUOTA_BYTES', String(DEFAULT_STORAGE_QUOTA_BYTES)),
    );
    return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_STORAGE_QUOTA_BYTES;
  }

  private formatBytes(bytes: number): string {
    if (bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const val = bytes / Math.pow(1024, idx);
    return `${val.toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
  }

  /**
   * AWS SigV4 imzalı Cloudflare R2 S3-uyumlu HTTP isteği gönderir (GET, PUT, DELETE).
   */
  private async sendR2Request(params: {
    method: 'GET' | 'PUT' | 'DELETE';
    accountId: string;
    accessKeyId: string;
    secretAccessKey: string;
    bucketName: string;
    key?: string;
    queryParams?: Record<string, string>;
    body?: Buffer;
    contentType?: string;
  }): Promise<Response> {
    const host = `${params.accountId}.r2.cloudflarestorage.com`;
    const encodedKey = params.key
      ? params.key.split('/').map(encodeURIComponent).join('/')
      : '';
    const canonicalUri = encodedKey ? `/${params.bucketName}/${encodedKey}` : `/${params.bucketName}`;

    const sortedQueryEntries = Object.entries(params.queryParams || {})
      .filter(([, v]) => v !== undefined && v !== null)
      .sort(([a], [b]) => a.localeCompare(b));
    const canonicalQueryString = sortedQueryEntries
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');

    const endpoint = canonicalQueryString
      ? `https://${host}${canonicalUri}?${canonicalQueryString}`
      : `https://${host}${canonicalUri}`;

    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const region = 'auto';
    const service = 's3';

    const payloadBuffer = params.body || Buffer.alloc(0);
    const payloadHash = crypto.createHash('sha256').update(payloadBuffer).digest('hex');

    const headerMap: Record<string, string> = {
      host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (params.contentType) {
      headerMap['content-type'] = params.contentType;
    }

    const sortedHeaderKeys = Object.keys(headerMap).sort();
    const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headerMap[k]}\n`).join('');
    const signedHeaders = sortedHeaderKeys.join(';');

    const canonicalRequest = [
      params.method,
      canonicalUri,
      canonicalQueryString,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      crypto.createHash('sha256').update(canonicalRequest).digest('hex'),
    ].join('\n');

    const hmac = (key: Buffer | string, data: string) =>
      crypto.createHmac('sha256', key).update(data).digest();

    const kDate = hmac(`AWS4${params.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, service);
    const kSigning = hmac(kService, 'aws4_request');
    const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

    const authorization =
      `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const fetchHeaders: Record<string, string> = {
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authorization,
    };
    if (params.contentType) {
      fetchHeaders['Content-Type'] = params.contentType;
    }

    return fetch(endpoint, {
      method: params.method,
      headers: fetchHeaders,
      body: params.method === 'PUT' ? new Uint8Array(payloadBuffer) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
  }

  /**
   * Cloudflare R2 bucket'ındaki tüm nesnelerin gerçek toplam bayt boyutunu ListObjectsV2 ile sayar.
   */
  async listBucketUsageR2(
    config: Pick<R2Config, 'accountId' | 'accessKeyId' | 'secretAccessKey'>,
    bucketName: string,
  ): Promise<{ totalBytes: number; objectCount: number }> {
    let totalBytes = 0;
    let objectCount = 0;
    let continuationToken: string | undefined = undefined;

    for (let page = 0; page < 50; page++) {
      const queryParams: Record<string, string> = { 'list-type': '2' };
      if (continuationToken) {
        queryParams['continuation-token'] = continuationToken;
      }

      const res = await this.sendR2Request({
        method: 'GET',
        accountId: config.accountId,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        bucketName,
        queryParams,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`R2 ListObjectsV2 hatası (${bucketName}, HTTP ${res.status}): ${errText.slice(0, 180)}`);
      }

      const xml = await res.text();
      const sizeMatches = xml.matchAll(/<Size>(\d+)<\/Size>/g);
      for (const m of sizeMatches) {
        totalBytes += Number(m[1]) || 0;
        objectCount += 1;
      }

      const truncatedMatch = xml.match(/<IsTruncated>(true|false)<\/IsTruncated>/i);
      const isTruncated = truncatedMatch?.[1]?.toLowerCase() === 'true';
      if (!isTruncated) break;

      const tokenMatch = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/);
      if (!tokenMatch?.[1]) break;
      continuationToken = tokenMatch[1]
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
    }

    return { totalBytes, objectCount };
  }

  /**
   * Cloudflare R2'den hem medya hem yedekleme (backup) bucket'larının canlı boyutunu senkronize eder.
   */
  async syncR2QuotaFromCloudflare(forceRefresh = false): Promise<R2SyncSnapshot | null> {
    const r2 = this.getR2Config();
    if (!r2) return null;

    if (!forceRefresh && this.redisService) {
      const cached = await this.redisService.get(R2_SNAPSHOT_CACHE_KEY);
      if (cached) {
        try {
          return JSON.parse(cached) as R2SyncSnapshot;
        } catch {
          // bozuk cache yoksay
        }
      }
    }

    try {
      const mediaUsage = await this.listBucketUsageR2(r2, r2.bucketName);
      let backupUsage = { totalBytes: 0, objectCount: 0 };
      if (r2.backupBucketName) {
        try {
          backupUsage = await this.listBucketUsageR2(r2, r2.backupBucketName);
        } catch (err: any) {
          this.logger.warn(`Backup bucket (${r2.backupBucketName}) sayılamadı: ${err.message}`);
        }
      }

      const snapshot: R2SyncSnapshot = {
        mediaBytes: mediaUsage.totalBytes,
        mediaCount: mediaUsage.objectCount,
        backupBytes: backupUsage.totalBytes,
        backupCount: backupUsage.objectCount,
        syncedAt: new Date().toISOString(),
      };

      if (this.redisService) {
        await this.redisService.set(
          R2_SNAPSHOT_CACHE_KEY,
          JSON.stringify(snapshot),
          R2_SNAPSHOT_TTL_SECONDS,
        );
      }

      return snapshot;
    } catch (err: any) {
      this.logger.warn(`Cloudflare R2 canlı kota senkronizasyonu başarısız: ${err.message}`);
      return null;
    }
  }

  /**
   * Cloudflare R2 bağlantısını gerçek ListObjectsV2 çağrısıyla doğrular (Admin Test butonu için).
   */
  async testR2Connection(override?: Partial<R2Config>): Promise<{ success: boolean; message: string }> {
    const envCfg = this.getR2Config();
    const accountId = override?.accountId?.trim() || envCfg?.accountId;
    const accessKeyId = override?.accessKeyId?.trim() || envCfg?.accessKeyId;
    const secretAccessKey = override?.secretAccessKey?.trim() || envCfg?.secretAccessKey;
    const bucketName = override?.bucketName?.trim() || envCfg?.bucketName;

    if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
      return {
        success: false,
        message: 'Cloudflare R2 ortam değişkenleri (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME) eksik.',
      };
    }

    try {
      const usage = await this.listBucketUsageR2(
        { accountId, accessKeyId, secretAccessKey },
        bucketName,
      );
      return {
        success: true,
        message: `Cloudflare R2 (${bucketName}) bağlantısı doğrulandı: ${usage.objectCount} nesne, ${this.formatBytes(usage.totalBytes)} kullanılıyor.`,
      };
    } catch (err: any) {
      return {
        success: false,
        message: err.message || 'Cloudflare R2 bağlantısı başarısız.',
      };
    }
  }

  /**
   * Aktif depolama sağlayıcısı için gerçek (R2 + backup bucket dahil) kota durumunu döndürür.
   */
  async getQuotaStatus(forceSync = false): Promise<StorageQuotaStatus> {
    const provider = this.getActiveProviderName();
    const quotaBytes = this.getQuotaLimitBytes();

    const raw = await this.mediaRepo
      .createQueryBuilder('m')
      .select('COALESCE(SUM(CAST(m.sizeBytes AS BIGINT)), 0)', 'usedBytes')
      .addSelect('COUNT(m.id)', 'fileCount')
      .where('m.provider = :provider', { provider })
      .getRawOne<{ usedBytes: string; fileCount: string }>();

    const dbMediaBytes = Math.max(0, Number(raw?.usedBytes || 0));
    const dbFileCount = Math.max(0, Number(raw?.fileCount || 0));

    let mediaBytes = dbMediaBytes;
    let backupBytes = 0;
    let fileCount = dbFileCount;
    let syncedWithCloudflare = false;
    let lastSyncedAt: string | null = null;

    if (provider === 'r2') {
      const snapshot = await this.syncR2QuotaFromCloudflare(forceSync);
      if (snapshot) {
        // R2 canlı sayımı ile DB toplamından hangisi yüksekse onu esas al (10 GB aşımını kesin engelle)
        mediaBytes = Math.max(dbMediaBytes, snapshot.mediaBytes);
        backupBytes = snapshot.backupBytes;
        fileCount = Math.max(dbFileCount, snapshot.mediaCount) + snapshot.backupCount;
        syncedWithCloudflare = true;
        lastSyncedAt = snapshot.syncedAt;
      }
    }

    const usedBytes = mediaBytes + backupBytes;
    const remainingBytes = Math.max(0, quotaBytes - usedBytes);
    const usagePercent = Math.min(100, Math.round((usedBytes / quotaBytes) * 10000) / 100);

    return {
      provider,
      usedBytes,
      mediaBytes,
      backupBytes,
      quotaBytes,
      remainingBytes,
      usagePercent,
      fileCount,
      usedFormatted: this.formatBytes(usedBytes),
      mediaFormatted: this.formatBytes(mediaBytes),
      backupFormatted: this.formatBytes(backupBytes),
      quotaFormatted: this.formatBytes(quotaBytes),
      remainingFormatted: this.formatBytes(remainingBytes),
      isWarning: usagePercent >= 80,
      isFull: usedBytes >= quotaBytes,
      syncedWithCloudflare,
      lastSyncedAt,
    };
  }

  private async reserveInflightBytes(sizeBytes: number): Promise<number> {
    if (this.redisService) {
      const val = await this.redisService.incrBy(R2_INFLIGHT_KEY, sizeBytes);
      await this.redisService.expire(R2_INFLIGHT_KEY, 120);
      return val;
    }
    this.localInflightBytes += sizeBytes;
    return this.localInflightBytes;
  }

  private async releaseInflightBytes(sizeBytes: number): Promise<void> {
    if (this.redisService) {
      const remaining = await this.redisService.decrBy(R2_INFLIGHT_KEY, sizeBytes);
      if (remaining <= 0) {
        await this.redisService.del(R2_INFLIGHT_KEY);
      }
      return;
    }
    this.localInflightBytes = Math.max(0, this.localInflightBytes - sizeBytes);
  }

  /**
   * Multer ile diske alınan dosyayı eşzamanlı yarışa dayanıklı 10 GB kota kontrolünden geçirir
   * ve aktif sağlayıcıya (local/R2) kaydeder.
   */
  async uploadMulterFile(file: Express.Multer.File): Promise<StoredMediaResult> {
    const normalizedPath = file.path.replace(/\\/g, '/');
    const relativePath = normalizedPath.includes('uploads/')
      ? normalizedPath.substring(normalizedPath.indexOf('uploads/'))
      : normalizedPath;

    const stat = await fs.promises.stat(file.path);
    const sizeBytes = file.size || stat.size || 0;
    const provider = this.getActiveProviderName();

    // Eşzamanlı yükleme yarış koşulunu engellemek için kota rezervasyonu
    const reservedTotal = await this.reserveInflightBytes(sizeBytes);
    try {
      const quota = await this.getQuotaStatus(false);
      // reservedTotal zaten mevcut dosyanın sizeBytes değerini içerir
      if (quota.usedBytes + reservedTotal > quota.quotaBytes) {
        fs.unlink(file.path, () => {});
        throw new PayloadTooLargeException(
          `Cloudflare/Depolama kotası sınırına ulaşıldı (${quota.usedFormatted} / ${quota.quotaFormatted}). 10 GB sınırını aşmamak için yükleme engellendi.`,
        );
      }

      if (provider === 'local') {
        const url = `/${relativePath}`;
        await this.saveMediaRecordLocked({
          key: relativePath,
          provider: 'local',
          mimeType: file.mimetype || 'application/octet-stream',
          sizeBytes: String(sizeBytes),
          url,
        });
        return {
          url,
          provider: 'local',
          key: relativePath,
          sizeBytes,
        };
      }

      const r2 = this.getR2Config()!;
      const key = relativePath.replace(/^uploads\//, '');
      const fileBuffer = await fs.promises.readFile(file.path);

      const response = await this.sendR2Request({
        method: 'PUT',
        accountId: r2.accountId,
        accessKeyId: r2.accessKeyId,
        secretAccessKey: r2.secretAccessKey,
        bucketName: r2.bucketName,
        key,
        body: fileBuffer,
        contentType: file.mimetype || 'application/octet-stream',
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        throw new Error(`Cloudflare R2 yükleme hatası (${response.status}): ${errorText}`);
      }

      // Buluta başarıyla yüklendikten sonra geçici yerel dosyayı temizle
      fs.unlink(file.path, () => {});

      const cleanPublicUrl = r2.publicUrl.endsWith('/') ? r2.publicUrl.slice(0, -1) : r2.publicUrl;
      const url = `${cleanPublicUrl}/${key}`;

      await this.saveMediaRecordLocked({
        key,
        provider: 'r2',
        mimeType: file.mimetype || 'application/octet-stream',
        sizeBytes: String(sizeBytes),
        url,
      });

      if (this.redisService) {
        await this.redisService.del(R2_SNAPSHOT_CACHE_KEY);
      }

      return {
        url,
        provider: 'r2',
        key,
        sizeBytes,
      };
    } finally {
      await this.releaseInflightBytes(sizeBytes);
    }
  }

  private async saveMediaRecordLocked(data: Partial<StoredMedia>): Promise<void> {
    if (this.dataSource) {
      await this.dataSource.transaction(async (manager) => {
        await manager.query('SELECT pg_advisory_xact_lock($1)', [QUOTA_ADVISORY_LOCK_KEY]);
        await manager.save(StoredMedia, manager.create(StoredMedia, data));
      });
      return;
    }
    await this.mediaRepo.save(this.mediaRepo.create(data));
  }

  /**
   * Gönderi, reklam veya OTA paketi silindiğinde hem Cloudflare R2 / yerel diskten hem stored_media tablosundan siler
   * ve 10 GB kotasından yer açar.
   */
  async deleteStoredMediaByUrl(url?: string | null): Promise<boolean> {
    if (!url || typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (!trimmed) return false;

    const record = await this.mediaRepo.findOne({ where: { url: trimmed } });
    if (!record) return false;

    try {
      if (record.provider === 'r2') {
        const r2 = this.getR2Config();
        if (r2) {
          const res = await this.sendR2Request({
            method: 'DELETE',
            accountId: r2.accountId,
            accessKeyId: r2.accessKeyId,
            secretAccessKey: r2.secretAccessKey,
            bucketName: r2.bucketName,
            key: record.key,
          });
          if (!res.ok && res.status !== 404) {
            this.logger.warn(`R2 silme uyarısı (${record.key}, HTTP ${res.status})`);
          }
        }
      } else if (record.provider === 'local') {
        const uploadsRoot = path.resolve(this.getLocalUploadsDir());
        const relativeKey = record.key.replace(/^\/?uploads\//, '');
        const fullPath = path.resolve(uploadsRoot, relativeKey);
        if (fullPath.startsWith(uploadsRoot + path.sep)) {
          await fs.promises.unlink(fullPath).catch(() => {});
        }
      }

      await this.mediaRepo.delete({ id: record.id });
      if (this.redisService) {
        await this.redisService.del(R2_SNAPSHOT_CACHE_KEY);
      }
      return true;
    } catch (err: any) {
      this.logger.warn(`Medya temizleme hatası (${trimmed}): ${err.message}`);
      return false;
    }
  }

  getLocalUploadsDir(): string {
    return path.join(process.cwd(), 'uploads');
  }
}
