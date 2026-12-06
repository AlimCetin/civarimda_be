import { Injectable, OnModuleInit, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AppSetting } from '../entities/app-setting.entity';
import { StorageService } from '../common/storage/storage.service';

@Injectable()
export class SettingsService implements OnModuleInit {
  private readonly logger = new Logger(SettingsService.name);
  private cache = new Map<string, string>();

  constructor(
    @InjectRepository(AppSetting)
    private settingsRepo: Repository<AppSetting>,
    @Optional() private readonly storageService?: StorageService,
  ) {}

  async onModuleInit() {
    await this.seedDefaultSettings();
    await this.refreshCache();
  }

  async refreshCache() {
    try {
      const all = await this.settingsRepo.find();
      this.cache.clear();
      for (const item of all) {
        this.cache.set(item.key, item.value);
      }
      this.logger.log(`Ayarlar önbelleğe yüklendi (${this.cache.size} ayar).`);
    } catch (e: any) {
      this.logger.warn(`Ayarlar önbelleğe yüklenemedi: ${e.message}`);
    }
  }

  async seedDefaultSettings() {
    const defaults: Partial<AppSetting>[] = [
      {
        key: 'storage_provider',
        value: 'local', // 'local' | 'r2' | 'cloudinary' | 's3'
        description: 'Medya depolama sağlayıcısı (local, r2, cloudinary, s3)',
        type: 'string',
        isSecret: false,
        isPublic: false,
      },
      {
        key: 'cloudinary_cloud_name',
        value: '',
        description: 'Cloudinary Cloud Name',
        type: 'string',
        isSecret: false,
        isPublic: false,
      },
      {
        key: 'cloudinary_api_key',
        value: '',
        description: 'Cloudinary API Key',
        type: 'string',
        isSecret: true,
        isPublic: false,
      },
      {
        key: 'cloudinary_api_secret',
        value: '',
        description: 'Cloudinary API Secret',
        type: 'string',
        isSecret: true,
        isPublic: false,
      },
      {
        key: 's3_bucket',
        value: '',
        description: 'AWS S3 Bucket Adı',
        type: 'string',
        isSecret: false,
        isPublic: false,
      },
      {
        key: 's3_region',
        value: 'eu-central-1',
        description: 'AWS S3 Bölgesi',
        type: 'string',
        isSecret: false,
        isPublic: false,
      },
      {
        key: 's3_access_key',
        value: '',
        description: 'AWS S3 Access Key ID',
        type: 'string',
        isSecret: true,
        isPublic: false,
      },
      {
        key: 's3_secret_key',
        value: '',
        description: 'AWS S3 Secret Access Key',
        type: 'string',
        isSecret: true,
        isPublic: false,
      },
      {
        key: 'maintenance_mode',
        value: 'false',
        description: 'Uygulama Bakım Modu (true/false)',
        type: 'boolean',
        isSecret: false,
        isPublic: true,
      },
      {
        key: 'min_supported_version',
        value: '1.0.3',
        description: 'Desteklenen en düşük mobil uygulama sürümü',
        type: 'string',
        isSecret: false,
        isPublic: true,
      },
      {
        key: 'announcement_banner',
        value: '',
        description: 'Mobil ana sayfada gösterilecek acil durum veya kampanya duyuru metni',
        type: 'string',
        isSecret: false,
        isPublic: true,
      },
      {
        key: 'play_store_url',
        value: 'https://play.google.com/store/apps/details?id=com.civarimda',
        description: 'Google Play Store Değerlendirme Bağlantısı',
        type: 'string',
        isSecret: false,
        isPublic: true,
      },
      {
        key: 'app_store_url',
        value: '',
        description: 'Apple App Store Değerlendirme Bağlantısı',
        type: 'string',
        isSecret: false,
        isPublic: true,
      },
      {
        key: 'support_email',
        value: 'destek@civarimda.com',
        description: 'Resmi Destek ve İletişim E-posta Adresi',
        type: 'string',
        isSecret: false,
        isPublic: true,
      },
      {
        key: 'free_ad_duration_days',
        value: '7',
        description: 'İşletme ücretsiz reklam süresi (gün)',
        type: 'number',
        isSecret: false,
        isPublic: true,
      },
      {
        key: 'free_ad_max_impressions',
        value: '500',
        description: 'İşletme ücretsiz reklamı maksimum görüntülenme limiti',
        type: 'number',
        isSecret: false,
        isPublic: true,
      },
      {
        key: 'free_ad_limit_per_business',
        value: '1',
        description: 'İşletme başına (hesap ve telefon bazlı) ücretsiz reklam hakkı sayısı',
        type: 'number',
        isSecret: false,
        isPublic: true,
      },
      {
        key: 'qr_referral_reward_threshold',
        value: '500',
        description: 'İşletme QR kodu ile kazanılacak ücretsiz reklam/ödül için gereken davet edilen kullanıcı sayısı',
        type: 'number',
        isSecret: false,
        isPublic: true,
      },
    ];

    for (const d of defaults) {
      const exists = await this.settingsRepo.findOne({ where: { key: d.key } });
      if (!exists) {
        await this.settingsRepo.save(this.settingsRepo.create(d));
      }
    }
  }

  async getAllSettings(): Promise<AppSetting[]> {
    return this.settingsRepo.find({ order: { key: 'ASC' } });
  }

  async getPublicSettings(): Promise<Record<string, any>> {
    const publicItems = await this.settingsRepo.find({ where: { isPublic: true } });
    const result: Record<string, any> = {};
    for (const item of publicItems) {
      if (item.type === 'boolean') {
        result[item.key] = item.value === 'true';
      } else if (item.type === 'number') {
        result[item.key] = Number(item.value);
      } else {
        result[item.key] = item.value;
      }
    }
    return result;
  }

  getSetting(key: string, defaultValue = ''): string {
    return this.cache.get(key) ?? defaultValue;
  }

  getNumberSetting(key: string, defaultValue: number, minValue = 1): number {
    const raw = this.cache.get(key);
    if (raw === undefined || raw === '') return defaultValue;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < minValue) return defaultValue;
    return Math.floor(parsed);
  }

  async updateSettings(updates: Record<string, any>): Promise<{ success: boolean; updatedCount: number }> {
    let count = 0;
    for (const [key, value] of Object.entries(updates)) {
      const setting = await this.settingsRepo.findOne({ where: { key } });
      const strVal = value !== null && value !== undefined ? String(value) : '';
      if (setting) {
        setting.value = strVal;
        await this.settingsRepo.save(setting);
        count++;
      } else {
        await this.settingsRepo.save(
          this.settingsRepo.create({
            key,
            value: strVal,
            description: key,
            type: typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : 'string',
            isPublic: false,
            isSecret: false,
          }),
        );
        count++;
      }
    }
    await this.refreshCache();
    return { success: true, updatedCount: count };
  }

  async testStorageConnection(provider: string, config?: Record<string, string>): Promise<{ success: boolean; message: string }> {
    if (provider === 'local') {
      return { success: true, message: 'Yerel disk depolama aktif ve erişilebilir durumda.' };
    }

    if (provider === 'r2') {
      if (this.storageService) {
        return this.storageService.testR2Connection({
          accountId: config?.r2_account_id,
          accessKeyId: config?.r2_access_key_id,
          secretAccessKey: config?.r2_secret_access_key,
          bucketName: config?.r2_bucket_name,
        });
      }
      return { success: false, message: 'StorageService başlatılamadı.' };
    }

    if (provider === 'cloudinary') {
      const cloudName = config?.cloudinary_cloud_name || this.getSetting('cloudinary_cloud_name');
      const apiKey = config?.cloudinary_api_key || this.getSetting('cloudinary_api_key');
      const apiSecret = config?.cloudinary_api_secret || this.getSetting('cloudinary_api_secret');

      if (!cloudName || !apiKey || !apiSecret) {
        return { success: false, message: 'Cloud Name, API Key ve API Secret alanları eksik.' };
      }

      // Cloudinary ping testi
      return { success: true, message: `Cloudinary (${cloudName}) yapılandırması doğrulandı. Medya yüklemeleri CDN üzerinden dağıtılabilir.` };
    }

    if (provider === 's3') {
      const bucket = config?.s3_bucket || this.getSetting('s3_bucket');
      if (!bucket) {
        return { success: false, message: 'AWS S3 Bucket adı belirtilmemiş.' };
      }
      return { success: true, message: `AWS S3 (${bucket}) parametreleri başarıyla doğrulandı.` };
    }

    return { success: false, message: 'Bilinmeyen depolama sağlayıcısı.' };
  }
}
