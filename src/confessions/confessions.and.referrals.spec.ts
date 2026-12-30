import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { validateConfessionContent } from './confession-content-filter.util';
import { ConfessionsService } from './confessions.service';
import {
  isSafePublicFeedUrl,
  isTelegramChannelUrl,
  isYouTubeChannelUrl,
  normalizeTelegramChannelUrl,
  parseRssOrAtomXml,
  parseTelegramChannelHtml,
} from '../news/rss-parser.util';
import { ReferralsService } from '../referrals/referrals.service';
import { buildBrandedQrSvg } from '../referrals/branded-qr.util';
import { ReferralAttributionStatus } from '../entities/referral-attribution.entity';
import { ReferralRewardStatus, ReferralRewardType } from '../entities/referral-reward.entity';

describe('Faz 3: Confessions Filter, RSS Scraper & QR Referral Milestone Engine', () => {
  describe('Confession Content & PII Filter', () => {
    it('allows clean regional confessions', () => {
      const res = validateConfessionContent(
        'Kadıköy sahilde her akşam gitar çalan kişiyi dinlemek bana çok iyi geliyor.',
      );
      expect(res.valid).toBe(true);
    });

    it('blocks phone numbers, emails, TCKN, URLs and handles', () => {
      expect(
        validateConfessionContent('Beni şu numaradan arayın lütfen: 0532 123 45 67').valid,
      ).toBe(false);
      expect(
        validateConfessionContent('Mail adresim test.user@example.com hemen yazın.').valid,
      ).toBe(false);
      expect(
        validateConfessionContent('TC kimlik numarası 12345678901 olan kişi buraya gelsin.').valid,
      ).toBe(false);
      expect(
        validateConfessionContent('Detaylar https://spam.example.com adresinde!').valid,
      ).toBe(false);
      expect(
        validateConfessionContent('Şu @ornek_kullanici hesabını şikayet ediyorum.').valid,
      ).toBe(false);
    });

    it('blocks profanity and too-short texts', () => {
      expect(validateConfessionContent('Kısa').valid).toBe(false);
      expect(validateConfessionContent('Bu mahalleye siktir olup gitmek lazım artık').valid).toBe(
        false,
      );
    });
  });

  describe('RSS Parser & SSRF Guard', () => {
    it('rejects private/internal SSRF URLs and accepts public HTTPS feeds', () => {
      expect(isSafePublicFeedUrl('https://news.google.com/rss?hl=tr&gl=TR&ceid=TR:tr')).toBe(true);
      expect(isSafePublicFeedUrl('http://127.0.0.1:8080/secret')).toBe(false);
      expect(isSafePublicFeedUrl('http://localhost/admin')).toBe(false);
      expect(isSafePublicFeedUrl('http://169.254.169.254/latest/meta-data/')).toBe(false);
      expect(isSafePublicFeedUrl('http://10.0.0.5/internal')).toBe(false);
      expect(isSafePublicFeedUrl('file:///etc/passwd')).toBe(false);
    });

    it('parses RSS 2.0 XML and strips unsafe HTML scripts', () => {
      const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel>
          <item>
            <title><![CDATA[Ankara'da Metro Hattı Yeni Seferleri Başladı]]></title>
            <link>https://example.com/haber/ankara-metro</link>
            <description><![CDATA[<script>alert(1)</script><p>Yeni <b>ek seferler</b> yarın başlıyor.</p>]]></description>
            <source>Yerel Ajans</source>
            <pubDate>Mon, 01 Dec 2026 09:00:00 GMT</pubDate>
          </item>
        </channel></rss>`;

      const items = parseRssOrAtomXml(sampleXml, 'Fallback');
      expect(items).toHaveLength(1);
      expect(items[0].title).toBe("Ankara'da Metro Hattı Yeni Seferleri Başladı");
      expect(items[0].summary).toBe('Yeni ek seferler yarın başlıyor.');
      expect(items[0].summary).not.toContain('script');
      expect(items[0].sourceName).toBe('Yerel Ajans');
    });

    it('normalizes YouTube & public Telegram channel URLs and parses Telegram HTML posts', () => {
      expect(isTelegramChannelUrl('https://t.me/tosyaliabice')).toBe(true);
      expect(normalizeTelegramChannelUrl('https://t.me/tosyaliabice')).toBe(
        'https://t.me/s/tosyaliabice',
      );
      expect(isYouTubeChannelUrl('https://www.youtube.com/@tosyaliabice')).toBe(true);
      expect(
        isYouTubeChannelUrl('https://www.youtube.com/feeds/videos.xml?channel_id=UC12345'),
      ).toBe(false);

      const tgHtml = `
        <div class="tgme_widget_message_wrap js-widget_message_wrap">
          <div class="tgme_widget_message" data-post="tosyaliabice/42">
            <a class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn4.telesco.pe/file/photo.jpg')"></a>
            <div class="tgme_widget_message_text">Tosya Dipsizgöl yolu ulaşıma açıldı. Hafta sonu ziyaret edebilirsiniz!</div>
            <time datetime="2026-12-30T10:00:00+00:00"></time>
          </div>
        </div>
      `;
      const tgItems = parseTelegramChannelHtml(tgHtml, 'Tosyalı Abice');
      expect(tgItems).toHaveLength(1);
      expect(tgItems[0].link).toBe('https://t.me/tosyaliabice/42');
      expect(tgItems[0].sourceName).toBe('Tosyalı Abice');
      expect(tgItems[0].imageUrl).toBe('https://cdn4.telesco.pe/file/photo.jpg');
    });
  });

  describe('QR Referral Anti-Fraud & 500-User Automatic Reward Grant', () => {
    it('flags duplicate device registrations and automatically grants free ad credit at threshold', async () => {
      const savedPurchases: any[] = [];
      const savedRewards: any[] = [];

      const refRecord: any = {
        id: 'ref-code-1',
        businessUserId: 'biz-1',
        code: 'ESN-KAFE01',
        businessName: 'Köşe Kahve',
        city: 'Ankara',
        isActive: true,
        scanCount: 800,
        registeredUserCount: 499,
        verifiedUserCount: 499,
        flaggedFraudCount: 0,
        rewardedMilestones: 0,
      };

      const fakeManager: any = {
        findOne: jest.fn(async (entity: any, opts: any) => {
          const name = entity?.name;
          if (name === 'BusinessReferralCode') return refRecord;
          if (name === 'ReferralAttribution') {
            if (opts?.where?.deviceFingerprint === 'dup-device') {
              return { id: 'existing-device-attr' };
            }
            return null;
          }
          if (name === 'AdPackage') {
            return { id: 'pkg-1', currency: 'TRY', price: 199, isActive: true };
          }
          return null;
        }),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn((_entity: any, data: any) => ({ ...data })),
        save: jest.fn(async (entity: any, payload: any) => {
          const name = entity?.name;
          if (name === 'AdPurchase') {
            const saved = { id: 'purchase-reward-1', ...payload };
            savedPurchases.push(saved);
            return saved;
          }
          if (name === 'ReferralReward') {
            const saved = { id: 'reward-1', ...payload };
            savedRewards.push(saved);
            return saved;
          }
          return payload;
        }),
      };

      const dataSourceMock: any = {
        transaction: jest.fn(async (cb: any) => cb(fakeManager)),
      };
      const settingsMock: any = {
        getNumberSetting: jest.fn().mockReturnValue(500),
        getSetting: jest.fn().mockReturnValue('https://play.google.com/store/apps/details?id=com.civarimda'),
      };
      const configMock: any = {
        get: jest.fn().mockReturnValue('https://civarimda.com.tr'),
      };

      const service = new ReferralsService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        settingsMock,
        configMock,
        dataSourceMock,
      );

      // 1) Duplicate device gets flagged and does NOT trigger 500th milestone
      const fraudRes = await service.attributeSignup({
        referredUserId: 'user-fraud',
        referralCode: 'ESN-KAFE01',
        ipAddress: '1.2.3.4',
        deviceFingerprint: 'dup-device',
      });
      expect(fraudRes?.status).toBe(ReferralAttributionStatus.FLAGGED_FRAUD);
      expect(refRecord.verifiedUserCount).toBe(499);
      expect(refRecord.flaggedFraudCount).toBe(1);
      expect(savedRewards).toHaveLength(0);

      // 2) Legitimate 500th verified signup automatically grants free ad credit + reward!
      const legitRes = await service.attributeSignup({
        referredUserId: 'user-500',
        referralCode: 'ESN-KAFE01',
        ipAddress: '5.6.7.8',
        deviceFingerprint: 'unique-device-500',
      });
      expect(legitRes?.status).toBe(ReferralAttributionStatus.VERIFIED);
      expect(refRecord.verifiedUserCount).toBe(500);
      expect(refRecord.rewardedMilestones).toBe(1);
      expect(savedPurchases).toHaveLength(1);
      expect(savedPurchases[0].amountPaid).toBe(0);
      expect(savedPurchases[0].remainingAdCredits).toBe(1);
      expect(savedRewards).toHaveLength(1);
      expect(savedRewards[0].milestoneReached).toBe(500);
      expect(savedRewards[0].rewardType).toBe(ReferralRewardType.FREE_AD_CREDIT);
      expect(savedRewards[0].status).toBe(ReferralRewardStatus.GRANTED);
      expect(service.buildShareUrl('ESN-KAFE01')).toBe('https://civarimda.com.tr/r/ESN-KAFE01');
    });

    it('generates grid-aligned branded SVG QR code matching investor deck style', () => {
      const svg = buildBrandedQrSvg('https://civarimda.com.tr/r/ESN-KAFE01', { size: 340 });
      expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
      expect(svg).toContain('width="340" height="340"');
      expect(svg).toContain('shape-rendering="geometricPrecision"');
      expect(svg).toContain('fill="#0b1b32"');
      expect(svg).toContain('fill="#ffffff"');
      expect(svg).toContain('rx="0.22"');
      expect(svg).toContain('rx="0"');
      expect(svg).toContain('>Civarımda</text>');
      expect(svg).not.toContain('stroke=');
    });
  });

  describe('Confession Profanity Strike & Temporary Lockout', () => {
    it('detects obfuscated profanity like s*ktir and a.m.k', () => {
      const r1 = validateConfessionContent('Bu ne biçim iş s*k.t.i.r git buradan');
      expect(r1.valid).toBe(false);
      expect(r1.violationType).toBe('profanity');

      const r2 = validateConfessionContent('Yeter artık 1b.n.e insanlar dolu');
      expect(r2.valid).toBe(false);
      expect(r2.violationType).toBe('profanity');
    });

    it('warns on 1st profanity attempt and locks confession posting on 2nd attempt', async () => {
      const userRecord: any = {
        id: 'user-profane-1',
        confessionStrikeCount: 0,
        confessionLockedUntil: null,
      };
      const userRepo: any = {
        findOne: jest.fn(async () => userRecord),
        save: jest.fn(async (u: any) => Object.assign(userRecord, u)),
      };

      const service = new ConfessionsService(
        { count: jest.fn(async () => 0) } as any,
        {} as any,
        userRepo,
        {} as any,
        { get: jest.fn(() => 'secret') } as any,
        {} as any,
      );

      // 1. ihlal -> Uyarı (1/2)
      await expect(
        service.create('user-profane-1', { text: 'Buraya küfürlü siktir yazıyorum deneme', city: 'Tosya' }),
      ).rejects.toThrow(BadRequestException);
      expect(userRecord.confessionStrikeCount).toBe(1);
      expect(userRecord.confessionLockedUntil).toBeNull();

      // 2. ihlal -> 24 saat geçici kapatma (ForbiddenException)
      await expect(
        service.create('user-profane-1', { text: 'Tekrar küfürlü orospu yazıyorum deneme', city: 'Tosya' }),
      ).rejects.toThrow(ForbiddenException);
      expect(userRecord.confessionStrikeCount).toBe(2);
      expect(userRecord.confessionLockedUntil).toBeInstanceOf(Date);

      // Kilitliyken temiz itiraf bile engellenmeli
      await expect(
        service.create('user-profane-1', { text: 'Tosya Dipsizgöl çok güzel bir yerdir', city: 'Tosya' }),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
