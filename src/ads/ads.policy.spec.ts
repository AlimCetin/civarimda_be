import { ForbiddenException } from '@nestjs/common';
import { AdsService } from './ads.service';
import { AdScope, AdType } from '../entities/ad.entity';

describe('Faz 2 Dynamic Free Ad Policy & Impression Deduplication', () => {
  const createAdsServiceMock = (settingsInit: Record<string, string> = {}) => {
    const settingsStore: Record<string, string> = {
      free_ad_duration_days: '7',
      free_ad_max_impressions: '500',
      free_ad_limit_per_business: '1',
      ...settingsInit,
    };

    const settingsService: any = {
      getNumberSetting: jest.fn((key: string, def: number, min = 1) => {
        const raw = settingsStore[key];
        if (raw === undefined) return def;
        const n = Number(raw);
        return Number.isFinite(n) && n >= min ? Math.floor(n) : def;
      }),
      updateSettings: jest.fn(async (updates: Record<string, any>) => {
        for (const [k, v] of Object.entries(updates)) {
          settingsStore[k] = String(v);
        }
        return { success: true, updatedCount: Object.keys(updates).length };
      }),
    };

    const dedupeSet = new Set<string>();
    const redisService: any = {
      setNx: jest.fn(async (key: string) => {
        if (dedupeSet.has(key)) return false;
        dedupeSet.add(key);
        return true;
      }),
      keys: jest.fn(async () => ['feed:u1:1:20:ankara']),
      mdel: jest.fn(async () => {}),
    };

    const savedAds: any[] = [];
    const adRepository: any = {
      createQueryBuilder: jest.fn(() => {
        let isExpireUpdate = false;
        const qb: any = {
          update: jest.fn(() => qb),
          set: jest.fn((obj: any) => {
            if (obj?.status === 'expired') isExpireUpdate = true;
            return qb;
          }),
          where: jest.fn(() => qb),
          andWhere: jest.fn(() => qb),
          execute: jest.fn(async () => ({ affected: isExpireUpdate ? 1 : 1 })),
        };
        return qb;
      }),
    };

    const userRepository: any = {
      findOne: jest.fn(async () => ({
        id: 'biz-1',
        isBusiness: true,
        businessName: 'Test Esnaf',
        businessPhone: '0555 123 45 67',
      })),
    };

    const activityLogRepository: any = {
      create: jest.fn((x: any) => x),
      save: jest.fn(async (x: any) => x),
    };

    const dataSource: any = {
      transaction: jest.fn(async (cb: any) => {
        const manager = {
          query: jest.fn(async () => []),
          count: jest.fn(async (_entity: any, opts: any) => {
            if (opts?.where?.createdBy) {
              return savedAds.filter((a) => a.createdBy === opts.where.createdBy && a.isFreeTier).length;
            }
            if (opts?.where?.businessPhone) {
              return savedAds.filter((a) => a.businessPhone === opts.where.businessPhone && a.isFreeTier).length;
            }
            return 0;
          }),
          create: jest.fn((_e: any, data: any) => ({
            ...data,
            id: `ad-${savedAds.length + 1}`,
            toObject: () => ({ ...data, id: `ad-${savedAds.length + 1}` }),
          })),
          save: jest.fn(async (_e: any, entity: any) => {
            savedAds.push(entity);
            return entity;
          }),
        };
        return cb(manager);
      }),
    };

    const service = new AdsService(
      adRepository,
      {} as any,
      {} as any,
      activityLogRepository,
      userRepository,
      settingsService,
      redisService,
      dataSource,
    );

    return { service, savedAds, settingsStore, redisService };
  };

  it('dynamically updates free ad policy in DB and enforces new limitPerBusiness & maxImpressions', async () => {
    const { service, savedAds } = createAdsServiceMock();

    expect(service.getFreeAdPolicy()).toEqual({
      durationDays: 7,
      maxImpressions: 500,
      limitPerBusiness: 1,
    });

    // Admin 2 hak, 14 gün, 1200 görüntülenme olarak değiştirir
    const updated = await service.updateFreeAdPolicy(
      { durationDays: 14, maxImpressions: 1200, limitPerBusiness: 2 },
      'admin-1',
    );
    expect(updated).toEqual({ durationDays: 14, maxImpressions: 1200, limitPerBusiness: 2 });

    // 1. ve 2. ücretsiz reklam izinli olmalı ve 1200 limit almalı
    const ad1 = await service.createFreeBusinessAd('biz-1', {
      title: 'Kampanya 1',
      type: AdType.IMAGE,
      mediaUrl: 'https://civarimda.com.tr/1.jpg',
      linkUrl: 'https://civarimda.com.tr',
      scope: AdScope.REGIONAL,
      city: 'Ankara',
    });
    expect(ad1.maxImpressions).toBe(1200);

    const ad2 = await service.createFreeBusinessAd('biz-1', {
      title: 'Kampanya 2',
      type: AdType.IMAGE,
      mediaUrl: 'https://civarimda.com.tr/2.jpg',
      linkUrl: 'https://civarimda.com.tr',
      scope: AdScope.REGIONAL,
      city: 'Ankara',
    });
    expect(ad2.maxImpressions).toBe(1200);
    expect(savedAds.length).toBe(2);

    // 3. ücretsiz reklam DB limitine (2) takılmalı
    await expect(
      service.createFreeBusinessAd('biz-1', {
        title: 'Kampanya 3',
        type: AdType.IMAGE,
        mediaUrl: 'https://civarimda.com.tr/3.jpg',
        linkUrl: 'https://civarimda.com.tr',
        scope: AdScope.REGIONAL,
        city: 'Ankara',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('deduplicates repeated impressions by same user within window and invalidates feed cache on expire', async () => {
    const { service, redisService } = createAdsServiceMock();
    const validUuid = '11111111-1111-4111-8111-111111111111';

    const first = await service.recordImpression(validUuid, 'viewer-1');
    expect(first.counted).toBe(true);
    expect(redisService.mdel).toHaveBeenCalled();

    const second = await service.recordImpression(validUuid, 'viewer-1');
    expect(second.counted).toBe(false);
    expect((second as any).deduplicated).toBe(true);
  });
});
