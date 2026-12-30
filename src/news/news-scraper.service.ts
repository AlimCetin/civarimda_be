import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import * as crypto from 'crypto';
import {
  NewsCategory,
  NewsScope,
  RegionalNews,
} from '../entities/regional-news.entity';
import { NewsSource } from '../entities/news-source.entity';
import { RedisService } from '../common/redis/redis.service';
import {
  isSafePublicFeedUrl,
  isTelegramChannelUrl,
  isYouTubeChannelUrl,
  normalizeTelegramChannelUrl,
  parseRssOrAtomXml,
  parseTelegramChannelHtml,
} from './rss-parser.util';

const DEFAULT_SCRAPE_CITIES = ['Tosya', 'Kastamonu', 'İstanbul', 'Ankara', 'İzmir', 'Bursa', 'Antalya'];
const AUTO_NEWS_RETENTION_DAYS = 7;

@Injectable()
export class NewsScraperService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NewsScraperService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @InjectRepository(RegionalNews)
    private readonly newsRepo: Repository<RegionalNews>,
    @InjectRepository(NewsSource)
    private readonly sourceRepo: Repository<NewsSource>,
    private readonly redisService: RedisService,
    private readonly configService: ConfigService,
  ) {}

  async onModuleInit() {
    await this.seedDefaultSources();

    const enabled = this.configService.get<string>('NEWS_AUTO_SCRAPE_ENABLED', 'true') !== 'false';
    const isTest = this.configService.get<string>('NODE_ENV') === 'test';
    if (!enabled || isTest) return;

    const intervalMinutes = Math.max(
      15,
      Number(this.configService.get<number>('NEWS_SCRAPE_INTERVAL_MINUTES', 60)) || 60,
    );

    // Başlangıçtan 30 sn sonra ilk taramayı arka planda tetikle, ardından periyodik sürdür
    setTimeout(() => {
      void this.runScheduledScrape();
    }, 30_000).unref();

    this.timer = setInterval(() => {
      void this.runScheduledScrape();
    }, intervalMinutes * 60 * 1000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async seedDefaultSources() {
    const defaults: Array<Partial<NewsSource>> = [
      {
        name: 'Google News Türkiye Gündem',
        feedUrl: 'https://news.google.com/rss?hl=tr&gl=TR&ceid=TR:tr',
        scope: NewsScope.NATIONAL,
        city: null,
        category: NewsCategory.NEWS,
        isActive: true,
      },
      {
        name: 'Türkiye Acil & Meteoroloji Duyuruları',
        feedUrl:
          'https://news.google.com/rss/search?q=AFAD+OR+meteoroloji+uyari+when:2d&hl=tr&gl=TR&ceid=TR:tr',
        scope: NewsScope.NATIONAL,
        city: null,
        category: NewsCategory.EMERGENCY,
        isActive: true,
      },
    ];

    for (const src of defaults) {
      const exists = await this.sourceRepo.findOne({ where: { feedUrl: src.feedUrl } });
      if (!exists) {
        await this.sourceRepo.save(this.sourceRepo.create(src));
      }
    }
  }

  buildGoogleNewsCityFeedUrl(city: string): string {
    const cleanCity = city.split('-')[0].trim();
    const query = encodeURIComponent(`"${cleanCity}" haber OR duyuru OR belediye when:3d`);
    return `https://news.google.com/rss/search?q=${query}&hl=tr&gl=TR&ceid=TR:tr`;
  }

  private computeHash(guidOrUrl: string, city: string | null): string {
    return crypto
      .createHash('sha256')
      .update(`${guidOrUrl.trim().toLowerCase()}|${(city || 'national').toLowerCase()}`)
      .digest('hex');
  }

  private async fetchXml(url: string): Promise<string> {
    if (!isSafePublicFeedUrl(url)) {
      throw new BadRequestException('Güvensiz veya geçersiz RSS kaynak adresi.');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': 'CivarimdaNewsBot/1.0 (+https://civarimda.com.tr)',
          Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return await response.text();
    } finally {
      clearTimeout(timeout);
    }
  }

  private async resolveYouTubeFeedUrl(channelUrl: string): Promise<string> {
    const channelMatch = channelUrl.match(/youtube\.com\/channel\/(UC[a-zA-Z0-9_-]+)/i);
    if (channelMatch) {
      return `https://www.youtube.com/feeds/videos.xml?channel_id=${channelMatch[1]}`;
    }

    const html = await this.fetchXml(channelUrl);
    const idMatch =
      html.match(/"externalId"\s*:\s*"(UC[a-zA-Z0-9_-]+)"/i) ||
      html.match(/itemprop="identifier"\s+content="(UC[a-zA-Z0-9_-]+)"/i) ||
      html.match(/channel_id=(UC[a-zA-Z0-9_-]+)/i);
    if (!idMatch) {
      throw new BadRequestException('YouTube kanal ID değeri çözümlenemedi.');
    }
    return `https://www.youtube.com/feeds/videos.xml?channel_id=${idMatch[1]}`;
  }

  async scrapeFeed(params: {
    feedUrl: string;
    sourceName: string;
    scope: NewsScope;
    city: string | null;
    category: NewsCategory;
    maxItems?: number;
  }): Promise<{ inserted: number; skipped: number }> {
    let parsedItems;
    if (isTelegramChannelUrl(params.feedUrl)) {
      const tgUrl = normalizeTelegramChannelUrl(params.feedUrl);
      const html = await this.fetchXml(tgUrl);
      parsedItems = parseTelegramChannelHtml(html, params.sourceName).slice(
        0,
        params.maxItems || 10,
      );
    } else {
      const resolvedFeedUrl = isYouTubeChannelUrl(params.feedUrl)
        ? await this.resolveYouTubeFeedUrl(params.feedUrl)
        : params.feedUrl;
      const xml = await this.fetchXml(resolvedFeedUrl);
      parsedItems = parseRssOrAtomXml(xml, params.sourceName).slice(0, params.maxItems || 10);
    }

    let inserted = 0;
    let skipped = 0;
    const expiresAt = new Date(Date.now() + AUTO_NEWS_RETENTION_DAYS * 24 * 60 * 60 * 1000);

    for (const item of parsedItems) {
      const externalHash = this.computeHash(item.guid || item.link, params.city);
      const exists = await this.newsRepo.findOne({
        where: { externalHash },
        select: ['id'],
      });
      if (exists) {
        skipped++;
        continue;
      }

      const entity = this.newsRepo.create({
        title: item.title,
        summary: item.summary,
        content: `${item.summary}\n\nKaynak: ${item.sourceName}`,
        category: params.category,
        scope: params.scope,
        city: params.scope === NewsScope.NATIONAL ? null : params.city,
        imageUrl: item.imageUrl,
        sourceUrl: item.link,
        sourceName: item.sourceName,
        externalHash,
        isAutoFetched: true,
        publishedAt: item.publishedAt,
        isPinned: false,
        isActive: true,
        publishedBy: 'system-news-bot',
        expiresAt,
      });

      await this.newsRepo.save(entity);
      inserted++;
    }

    return { inserted, skipped };
  }

  /**
   * Kullanıcı bir şehri açtığında son 2 saat içinde o şehir taranmadıysa arka planda web'den otomatik çeker.
   */
  async ensureCityNewsFresh(city: string): Promise<void> {
    const cleanCity = city.split('-')[0].trim();
    if (cleanCity.length < 2) return;

    const throttleKey = `news:city_sync:${cleanCity.toLowerCase()}`;
    const shouldFetch = await this.redisService.setNx(throttleKey, '1', 2 * 60 * 60);
    if (!shouldFetch) return;

    try {
      const feedUrl = this.buildGoogleNewsCityFeedUrl(cleanCity);
      const res = await this.scrapeFeed({
        feedUrl,
        sourceName: `${cleanCity} Bölgesel Haber`,
        scope: NewsScope.REGIONAL,
        city: cleanCity,
        category: NewsCategory.NEWS,
        maxItems: 8,
      });
      this.logger.log(`Otomatik şehir taraması (${cleanCity}): +${res.inserted} yeni haber`);
    } catch (err: any) {
      this.logger.warn(`Şehir haber taraması başarısız (${cleanCity}): ${err.message}`);
    }
  }

  /**
   * Çoklu sunucu kurulumlarında yalnızca tek bir örneğin tarama yapması için Redis dağıtık kilidi kullanır.
   */
  async runScheduledScrape(): Promise<{ inserted: number; skipped: number; sourcesProcessed: number }> {
    const acquired = await this.redisService.setNx('cron:news_scraper_lock', String(Date.now()), 50 * 60);
    if (!acquired) {
      return { inserted: 0, skipped: 0, sourcesProcessed: 0 };
    }
    return this.scrapeAllNow();
  }

  async scrapeAllNow(targetCity?: string): Promise<{
    inserted: number;
    skipped: number;
    sourcesProcessed: number;
  }> {
    let totalInserted = 0;
    let totalSkipped = 0;
    let sourcesProcessed = 0;

    if (targetCity && targetCity.trim()) {
      const cleanCity = targetCity.split('-')[0].trim();
      try {
        const res = await this.scrapeFeed({
          feedUrl: this.buildGoogleNewsCityFeedUrl(cleanCity),
          sourceName: `${cleanCity} Web Haber`,
          scope: NewsScope.REGIONAL,
          city: cleanCity,
          category: NewsCategory.NEWS,
          maxItems: 10,
        });
        totalInserted += res.inserted;
        totalSkipped += res.skipped;
        sourcesProcessed++;
      } catch (err: any) {
        this.logger.warn(`Hedef şehir taraması hatası (${cleanCity}): ${err.message}`);
      }
      return { inserted: totalInserted, skipped: totalSkipped, sourcesProcessed };
    }

    const sources = await this.sourceRepo.find({ where: { isActive: true } });
    for (const src of sources) {
      try {
        const res = await this.scrapeFeed({
          feedUrl: src.feedUrl,
          sourceName: src.name,
          scope: src.scope,
          city: src.city,
          category: src.category,
          maxItems: 10,
        });
        totalInserted += res.inserted;
        totalSkipped += res.skipped;
        sourcesProcessed++;
        await this.sourceRepo.update(
          { id: src.id },
          {
            lastFetchedAt: new Date(),
            lastError: null,
            fetchedCount: (src.fetchedCount || 0) + res.inserted,
          },
        );
      } catch (err: any) {
        this.logger.warn(`RSS kaynak tarama hatası (${src.name}): ${err.message}`);
        await this.sourceRepo.update(
          { id: src.id },
          { lastFetchedAt: new Date(), lastError: String(err.message || 'Fetch hatası').slice(0, 290) },
        );
      }
    }

    for (const city of DEFAULT_SCRAPE_CITIES) {
      try {
        const res = await this.scrapeFeed({
          feedUrl: this.buildGoogleNewsCityFeedUrl(city),
          sourceName: `${city} Bölgesel Haber`,
          scope: NewsScope.REGIONAL,
          city,
          category: NewsCategory.NEWS,
          maxItems: 5,
        });
        totalInserted += res.inserted;
        totalSkipped += res.skipped;
        sourcesProcessed++;
      } catch (err: any) {
        this.logger.warn(`Varsayılan şehir taraması hatası (${city}): ${err.message}`);
      }
    }

    return { inserted: totalInserted, skipped: totalSkipped, sourcesProcessed };
  }

  async listSources(): Promise<NewsSource[]> {
    return this.sourceRepo.find({ order: { createdAt: 'DESC' } });
  }

  async createSource(dto: {
    name: string;
    feedUrl: string;
    scope?: NewsScope;
    city?: string | null;
    category?: NewsCategory;
  }): Promise<NewsSource> {
    if (!isSafePublicFeedUrl(dto.feedUrl)) {
      throw new BadRequestException('Yalnızca genel erişilebilir http/https RSS URL adresleri eklenebilir.');
    }
    const entity = this.sourceRepo.create({
      name: dto.name.trim(),
      feedUrl: dto.feedUrl.trim(),
      scope: dto.scope || NewsScope.REGIONAL,
      city: dto.scope === NewsScope.NATIONAL ? null : dto.city?.trim() || null,
      category: dto.category || NewsCategory.NEWS,
      isActive: true,
    });
    return this.sourceRepo.save(entity);
  }

  async deleteSource(id: string): Promise<{ success: boolean }> {
    await this.sourceRepo.delete(id);
    return { success: true };
  }
}
