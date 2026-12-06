import { Injectable } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { RedisService } from '../redis/redis.service';

interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

/**
 * Redis destekli (Redis kapalıysa otomatik bellek içi fallback) ThrottlerStorage.
 * Çoklu sunucu/container dağıtımlarında rate-limit sayaçlarını paylaşır.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(private readonly redisService: RedisService) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const safeTtlMs = ttl < 1000 ? ttl * 1000 : ttl;
    const ttlSeconds = Math.max(1, Math.ceil(safeTtlMs / 1000));
    const blockSeconds = blockDuration > 0 ? Math.max(1, Math.ceil(blockDuration / 1000)) : 0;

    const hitKey = `throttle:hits:${throttlerName}:${key}`;
    const blockKey = `throttle:block:${throttlerName}:${key}`;

    // Aktif blok kontrolü
    if (blockSeconds > 0) {
      const blockedTtl = await this.redisService.ttl(blockKey);
      if (blockedTtl > 0) {
        const currentHits = parseInt((await this.redisService.get(hitKey)) || String(limit + 1), 10);
        const remainingHitTtl = Math.max(0, await this.redisService.ttl(hitKey));
        return {
          totalHits: currentHits,
          timeToExpire: remainingHitTtl * 1000,
          isBlocked: true,
          timeToBlockExpire: blockedTtl * 1000,
        };
      }
    }

    const totalHits = await this.redisService.incr(hitKey);
    if (totalHits === 1) {
      await this.redisService.expire(hitKey, ttlSeconds);
    }

    let remainingSeconds = await this.redisService.ttl(hitKey);
    if (remainingSeconds <= 0) {
      await this.redisService.expire(hitKey, ttlSeconds);
      remainingSeconds = ttlSeconds;
    }

    let isBlocked = false;
    let timeToBlockExpire = 0;

    if (totalHits > limit && blockSeconds > 0) {
      await this.redisService.set(blockKey, '1', blockSeconds);
      isBlocked = true;
      timeToBlockExpire = blockSeconds * 1000;
    }

    return {
      totalHits,
      timeToExpire: remainingSeconds * 1000,
      isBlocked,
      timeToBlockExpire,
    };
  }
}
