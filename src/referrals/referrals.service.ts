import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { DataSource, MoreThan, Repository } from 'typeorm';
import * as crypto from 'crypto';
import * as QRCode from 'qrcode';
import { buildBrandedQrSvg } from './branded-qr.util';
import { BusinessReferralCode } from '../entities/business-referral-code.entity';
import {
  ReferralAttribution,
  ReferralAttributionStatus,
} from '../entities/referral-attribution.entity';
import {
  ReferralReward,
  ReferralRewardStatus,
  ReferralRewardType,
} from '../entities/referral-reward.entity';
import { User } from '../entities/user.entity';
import { AdPackage } from '../entities/ad-package.entity';
import { AdPurchase, PaymentStatus } from '../entities/ad-purchase.entity';
import { SettingsService } from '../settings/settings.service';
import { isValidId } from '../common/utils/id.util';

const DEFAULT_REWARD_THRESHOLD = 500;
const MAX_SIGNUPS_PER_IP_24H = 3;

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

@Injectable()
export class ReferralsService {
  private readonly logger = new Logger(ReferralsService.name);

  constructor(
    @InjectRepository(BusinessReferralCode)
    private readonly codeRepo: Repository<BusinessReferralCode>,
    @InjectRepository(ReferralAttribution)
    private readonly attributionRepo: Repository<ReferralAttribution>,
    @InjectRepository(ReferralReward)
    private readonly rewardRepo: Repository<ReferralReward>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(AdPackage)
    private readonly packageRepo: Repository<AdPackage>,
    @InjectRepository(AdPurchase)
    private readonly purchaseRepo: Repository<AdPurchase>,
    private readonly settingsService: SettingsService,
    private readonly configService: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  getPublicBaseUrl(): string {
    return this.configService
      .get<string>('APP_PUBLIC_URL', 'https://civarimda.com.tr')
      .replace(/\/$/, '');
  }

  getRewardThreshold(): number {
    return this.settingsService.getNumberSetting(
      'qr_referral_reward_threshold',
      DEFAULT_REWARD_THRESHOLD,
      10,
    );
  }

  async updateRewardThreshold(threshold: number): Promise<{ threshold: number }> {
    await this.settingsService.updateSettings({
      qr_referral_reward_threshold: threshold,
    });
    return { threshold: this.getRewardThreshold() };
  }

  buildShareUrl(code: string): string {
    return `${this.getPublicBaseUrl()}/r/${encodeURIComponent(code)}`;
  }

  private async generateUniqueCode(): Promise<string> {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 10; attempt++) {
      const bytes = crypto.randomBytes(6);
      let suffix = '';
      for (let i = 0; i < 6; i++) {
        suffix += alphabet[bytes[i] % alphabet.length];
      }
      const candidate = `ESN-${suffix}`;
      const existing = await this.codeRepo.findOne({ where: { code: candidate } });
      if (!existing) return candidate;
    }
    return `ESN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  }

  async getOrCreateBusinessCode(businessUserId: string): Promise<BusinessReferralCode> {
    const user = await this.userRepo.findOne({ where: { id: businessUserId } });
    if (!user || !user.isBusiness || !user.businessName) {
      throw new ForbiddenException(
        'İşletmeye özel QR kod oluşturabilmek için önce işletme profilinizi tamamlamalısınız.',
      );
    }

    let record = await this.codeRepo.findOne({ where: { businessUserId } });
    if (!record) {
      const code = await this.generateUniqueCode();
      record = this.codeRepo.create({
        businessUserId,
        code,
        businessName: user.businessName,
        city: user.businessCity || '',
        isActive: true,
      });
      record = await this.codeRepo.save(record);
    } else if (record.businessName !== user.businessName || record.city !== (user.businessCity || '')) {
      record.businessName = user.businessName;
      record.city = user.businessCity || '';
      record = await this.codeRepo.save(record);
    }

    return record;
  }

  async getMyBusinessQrDashboard(businessUserId: string) {
    const record = await this.getOrCreateBusinessCode(businessUserId);
    const shareUrl = this.buildShareUrl(record.code);
    const threshold = this.getRewardThreshold();

    const qrSvg = buildBrandedQrSvg(shareUrl, { size: 512, margin: 2 });
    const [qrPngDataUrl, rewards] = await Promise.all([
      QRCode.toDataURL(shareUrl, {
        width: 512,
        margin: 2,
        errorCorrectionLevel: 'H',
        color: { dark: '#0b1b32', light: '#ffffff' },
      }),
      this.rewardRepo.find({
        where: { businessUserId },
        order: { createdAt: 'DESC' },
      }),
    ]);

    const currentCycleCount = record.verifiedUserCount % threshold;
    const nextMilestone = (Math.floor(record.verifiedUserCount / threshold) + 1) * threshold;
    const remainingForNextReward = Math.max(0, nextMilestone - record.verifiedUserCount);
    const progressPercent = Math.min(100, Math.round((currentCycleCount / threshold) * 100));

    return {
      code: record.code,
      businessName: record.businessName,
      city: record.city,
      shareUrl,
      posterUrl: `${this.getPublicBaseUrl()}/r/${encodeURIComponent(record.code)}/poster`,
      qrPngDataUrl,
      qrSvg,
      stats: {
        scanCount: record.scanCount,
        registeredUserCount: record.registeredUserCount,
        verifiedUserCount: record.verifiedUserCount,
        flaggedFraudCount: record.flaggedFraudCount,
        rewardThreshold: threshold,
        rewardedMilestones: record.rewardedMilestones,
        nextMilestone,
        remainingForNextReward,
        progressPercent,
      },
      rewards,
    };
  }

  /**
   * Kapıya asılmak üzere A4 / A5 yazdırılabilir yüksek kaliteli QR afiş HTML'i üretir.
   */
  async buildPrintablePosterHtml(code: string): Promise<string> {
    const record = await this.codeRepo.findOne({
      where: { code: code.trim().toUpperCase(), isActive: true },
    });
    if (!record) {
      throw new NotFoundException('İşletme QR kodu bulunamadı.');
    }

    const shareUrl = this.buildShareUrl(record.code);
    const qrSvg = buildBrandedQrSvg(shareUrl, { size: 340, margin: 2 });

    const safeBizName = escapeHtml(record.businessName);
    const safeCity = escapeHtml(record.city);
    const safeCode = escapeHtml(record.code);
    const safeUrl = escapeHtml(shareUrl);

    return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeBizName} — Civarımda QR Afişi</title>
  <style>
    @page { size: A4 portrait; margin: 16mm; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f1f5f9; color: #0f172a; display: flex; justify-content: center; padding: 24px; }
    .poster { width: 100%; max-width: 680px; background: #ffffff; border: 4px solid #0f172a; border-radius: 28px; padding: 40px 32px; text-align: center; box-shadow: 0 20px 50px rgba(15,23,42,0.12); }
    .brand { display: inline-block; background: #0095f6; color: #fff; font-weight: 800; font-size: 16px; letter-spacing: 1.5px; padding: 8px 20px; border-radius: 999px; margin-bottom: 18px; }
    h1 { font-size: 34px; margin: 0 0 8px; color: #0f172a; }
    .city { font-size: 16px; color: #64748b; margin-bottom: 24px; font-weight: 600; }
    .headline { font-size: 22px; font-weight: 800; color: #0284c7; margin: 0 0 10px; }
    .sub { font-size: 15px; color: #334155; max-width: 500px; margin: 0 auto 24px; line-height: 1.5; }
    .qr-wrap { display: inline-block; padding: 18px; background: #fff; border: 3px dashed #0095f6; border-radius: 22px; margin-bottom: 20px; }
    .code-box { display: inline-block; background: #f8fafc; border: 2px solid #cbd5e1; border-radius: 14px; padding: 12px 24px; font-family: monospace; font-size: 22px; font-weight: 800; letter-spacing: 2px; color: #0f172a; margin-bottom: 12px; }
    .url { font-size: 13px; color: #64748b; margin-top: 6px; }
    .steps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 26px; text-align: left; }
    .step { background: #f8fafc; border-radius: 12px; padding: 14px; border: 1px solid #e2e8f0; }
    .step b { display: block; color: #0095f6; font-size: 14px; margin-bottom: 4px; }
    .step span { font-size: 12px; color: #475569; }
    .print-btn { margin-top: 24px; padding: 12px 28px; background: #0f172a; color: #fff; border: none; border-radius: 10px; font-size: 15px; font-weight: 700; cursor: pointer; }
    @media print { body { background: #fff; padding: 0; } .poster { box-shadow: none; } .print-btn { display: none; } }
  </style>
</head>
<body>
  <div class="poster">
    <div class="brand">CİVARIMDA</div>
    <h1>${safeBizName}</h1>
    ${safeCity ? `<div class="city">${safeCity}</div>` : ''}
    <div class="headline">QR Kodu Okut, İndirimleri ve Fırsatları Yakala!</div>
    <p class="sub">Telefonunuzun kamerasını aşağıdaki QR koda tutun, Civarımda uygulamasını ücretsiz indirin ve bu işletmenin özel kampanyalarından yararlanın.</p>
    <div class="qr-wrap">${qrSvg}</div>
    <div><div class="code-box">${safeCode}</div></div>
    <div class="url">${safeUrl}</div>
    <div class="steps">
      <div class="step"><b>1. Kamerayı Aç</b><span>QR kodu telefon kameranızla okutun.</span></div>
      <div class="step"><b>2. Uygulamayı İndir</b><span>Play Store veya App Store'dan ücretsiz yükleyin.</span></div>
      <div class="step"><b>3. Kayıt Ol & Kazan</b><span>Kod otomatik tanımlanır, indirimler hemen açılır.</span></div>
    </div>
    <button type="button" id="printPosterBtn" class="print-btn">Yazdır / PDF Kaydet</button>
  </div>
  <script>
    document.getElementById('printPosterBtn')?.addEventListener('click', function () {
      window.print();
    });
  </script>
</body>
</html>`;
  }

  /**
   * Müşteri kapıdaki QR kodu okuttuğunda çalışır: tıklamayı sayar, Android/iOS mağaza + deep link sayfası döner.
   */
  async handlePublicScan(code: string) {
    const normalized = (code || '').trim().toUpperCase();
    const record = await this.codeRepo.findOne({
      where: { code: normalized, isActive: true },
    });
    if (!record) {
      return null;
    }

    await this.codeRepo.increment({ id: record.id }, 'scanCount', 1);

    const playStoreBase = this.settingsService.getSetting(
      'play_store_url',
      'https://play.google.com/store/apps/details?id=com.civarimda',
    );
    const appStoreUrl = this.settingsService.getSetting('app_store_url', '');
    const referrerParam = encodeURIComponent(`ref=${record.code}`);
    const playStoreWithReferrer = playStoreBase.includes('?')
      ? `${playStoreBase}&referrer=${referrerParam}`
      : `${playStoreBase}?referrer=${referrerParam}`;

    const deepLink = `civarimda://r/${encodeURIComponent(record.code)}`;

    return {
      record,
      deepLink,
      playStoreWithReferrer,
      appStoreUrl,
    };
  }

  /**
   * Yeni kullanıcı kayıt olurken referans kodu varsa anti-fraud denetimi yapar,
   * geçerliyse işletme sayacını artırır ve 500 (veya DB eşiği) dolduğunda ödül + ücretsiz reklam kredisi tanımlar!
   */
  async attributeSignup(params: {
    referredUserId: string;
    referralCode?: string | null;
    ipAddress?: string | null;
    deviceFingerprint?: string | null;
  }) {
    const normalizedCode = (params.referralCode || '').trim().toUpperCase();
    if (!normalizedCode) return null;

    const threshold = this.getRewardThreshold();

    return this.dataSource.transaction(async (manager) => {
      const refRecord = await manager.findOne(BusinessReferralCode, {
        where: { code: normalizedCode, isActive: true },
        lock: { mode: 'pessimistic_write' },
      });
      if (!refRecord) return null;

      // Kendi QR kodunu kullanma koruması
      if (refRecord.businessUserId === params.referredUserId) {
        return null;
      }

      // Kullanıcı zaten bir işletmeye atanmışsa tekrar yazma
      const existingAttribution = await manager.findOne(ReferralAttribution, {
        where: { referredUserId: params.referredUserId },
      });
      if (existingAttribution) return existingAttribution;

      // Anti-fraud kontrolleri: aynı IP'den 24 saatte 3'ten fazla kayıt veya aynı cihaz parmak izi tekrarı
      let status = ReferralAttributionStatus.VERIFIED;
      let flagReason: string | null = null;

      if (params.ipAddress) {
        const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const ipRecentCount = await manager.count(ReferralAttribution, {
          where: {
            businessUserId: refRecord.businessUserId,
            ipAddress: params.ipAddress,
            createdAt: MoreThan(since24h),
          },
        });
        if (ipRecentCount >= MAX_SIGNUPS_PER_IP_24H) {
          status = ReferralAttributionStatus.FLAGGED_FRAUD;
          flagReason = `Aynı IP adresinden 24 saatte ${ipRecentCount + 1} referans kaydı tespit edildi.`;
        }
      }

      if (status === ReferralAttributionStatus.VERIFIED && params.deviceFingerprint) {
        const dupDevice = await manager.findOne(ReferralAttribution, {
          where: {
            businessUserId: refRecord.businessUserId,
            deviceFingerprint: params.deviceFingerprint,
          },
        });
        if (dupDevice) {
          status = ReferralAttributionStatus.FLAGGED_FRAUD;
          flagReason = 'Aynı cihazdan mükerrer referans kaydı tespit edildi.';
        }
      }

      const attribution = manager.create(ReferralAttribution, {
        referralCodeId: refRecord.id,
        businessUserId: refRecord.businessUserId,
        referredUserId: params.referredUserId,
        codeUsed: refRecord.code,
        deviceFingerprint: params.deviceFingerprint || null,
        ipAddress: params.ipAddress || null,
        status,
        flagReason,
      });
      await manager.save(ReferralAttribution, attribution);

      refRecord.registeredUserCount += 1;
      if (status === ReferralAttributionStatus.VERIFIED) {
        refRecord.verifiedUserCount += 1;
      } else {
        refRecord.flaggedFraudCount += 1;
      }

      // 500 (veya DB eşiği) kilometre taşı ödülü kontrolü
      const reachedMilestones = Math.floor(refRecord.verifiedUserCount / threshold);
      if (reachedMilestones > refRecord.rewardedMilestones) {
        for (let m = refRecord.rewardedMilestones + 1; m <= reachedMilestones; m++) {
          const milestoneCount = m * threshold;

          // Otomatik ücretsiz reklam paketi kredisi tanımla (aktif ilk bölgesel veya herhangi bir paket)
          const rewardPkg =
            (await manager.findOne(AdPackage, {
              where: { isActive: true },
              order: { price: 'ASC' },
            })) || null;

          let grantedPurchaseId: string | null = null;
          if (rewardPkg) {
            const rewardPurchase = manager.create(AdPurchase, {
              userId: refRecord.businessUserId,
              packageId: rewardPkg.id,
              amountPaid: 0,
              currency: rewardPkg.currency,
              paymentStatus: PaymentStatus.PAID,
              paymentReference: `QR-REWARD-${milestoneCount}-${refRecord.code}`,
              remainingAdCredits: 1,
            });
            const savedPurchase = await manager.save(AdPurchase, rewardPurchase);
            grantedPurchaseId = savedPurchase.id;
          }

          const reward = manager.create(ReferralReward, {
            businessUserId: refRecord.businessUserId,
            referralCodeId: refRecord.id,
            milestoneReached: milestoneCount,
            rewardType: ReferralRewardType.FREE_AD_CREDIT,
            status: grantedPurchaseId
              ? ReferralRewardStatus.GRANTED
              : ReferralRewardStatus.PENDING_PAYOUT,
            adPurchaseId: grantedPurchaseId,
            note: `${milestoneCount} doğrulanmış kullanıcı hedefine ulaşıldı — otomatik ücretsiz reklam kredisi tanımlandı.`,
          });
          await manager.save(ReferralReward, reward);
        }

        refRecord.rewardedMilestones = reachedMilestones;
      }

      await manager.save(BusinessReferralCode, refRecord);
      return attribution;
    });
  }

  async getAdminOverview() {
    const threshold = this.getRewardThreshold();
    const [codes, rewards] = await Promise.all([
      this.codeRepo.find({ order: { verifiedUserCount: 'DESC', scanCount: 'DESC' } }),
      this.rewardRepo.find({ order: { createdAt: 'DESC' }, take: 100 }),
    ]);

    const totals = codes.reduce(
      (acc, c) => {
        acc.totalScans += c.scanCount;
        acc.totalRegistered += c.registeredUserCount;
        acc.totalVerified += c.verifiedUserCount;
        acc.totalFlagged += c.flaggedFraudCount;
        acc.totalRewards += c.rewardedMilestones;
        return acc;
      },
      {
        totalBusinesses: codes.length,
        totalScans: 0,
        totalRegistered: 0,
        totalVerified: 0,
        totalFlagged: 0,
        totalRewards: 0,
      },
    );

    return {
      rewardThreshold: threshold,
      publicBaseUrl: this.getPublicBaseUrl(),
      summary: totals,
      businesses: codes.map((c) => ({
        ...c,
        shareUrl: this.buildShareUrl(c.code),
        posterUrl: `${this.getPublicBaseUrl()}/r/${encodeURIComponent(c.code)}/poster`,
        progressPercent: Math.min(100, Math.round(((c.verifiedUserCount % threshold) / threshold) * 100)),
        nextMilestone: (Math.floor(c.verifiedUserCount / threshold) + 1) * threshold,
      })),
      rewards,
    };
  }

  async updateRewardAdmin(
    rewardId: string,
    patch: { status?: ReferralRewardStatus; rewardType?: ReferralRewardType; note?: string },
  ) {
    if (!isValidId(rewardId)) {
      throw new BadRequestException('Geçersiz ödül kimliği.');
    }
    const reward = await this.rewardRepo.findOne({ where: { id: rewardId } });
    if (!reward) {
      throw new NotFoundException('Ödül kaydı bulunamadı.');
    }
    if (patch.status) reward.status = patch.status;
    if (patch.rewardType) reward.rewardType = patch.rewardType;
    if (patch.note !== undefined) reward.note = patch.note;
    return this.rewardRepo.save(reward);
  }
}
