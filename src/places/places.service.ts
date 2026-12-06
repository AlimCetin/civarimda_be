import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, In } from 'typeorm';
import { Place } from '../entities/place.entity';
import { PlaceRating } from '../entities/place-rating.entity';
import { ItemComment } from '../entities/item-comment.entity';
import { User } from '../entities/user.entity';
import { CreatePlaceDto, UpdatePlaceDto } from './dto/place.dto';
import { applyHaversineGeoFilter } from '../common/utils/geo.util';
import { getMutuallyBlockedUserIds } from '../common/utils/block.util';

export interface FindPlacesOptions {
  city?: string;
  category?: string;
  lat?: number;
  lng?: number;
  radiusKm?: number;
  priceLevel?: string;
  hiddenGemOnly?: boolean;
  minRating?: number;
  sortBy?: 'distance' | 'rating' | 'newest';
  currentUserId?: string | null;
}

@Injectable()
export class PlacesService {
  constructor(
    @InjectRepository(Place) private placeRepo: Repository<Place>,
    @InjectRepository(PlaceRating) private ratingRepo: Repository<PlaceRating>,
    @InjectRepository(ItemComment) private commentRepo: Repository<ItemComment>,
    @InjectRepository(User) private userRepo: Repository<User>,
    private readonly dataSource: DataSource,
  ) {}

  private formatPlace(
    place: Place,
    currentUserId?: string | null,
    distanceKm?: number | null,
    userRating?: number | null,
  ) {
    const base = place.toObject(distanceKm);
    const likes = place.likes || [];
    return {
      ...base,
      likeCount: likes.length,
      isLiked: currentUserId ? likes.includes(currentUserId) : false,
      userRating: userRating ?? null,
    };
  }

  async findAll(options: FindPlacesOptions): Promise<any[]> {
    const {
      city,
      category,
      lat,
      lng,
      radiusKm,
      priceLevel,
      hiddenGemOnly,
      minRating,
      sortBy,
      currentUserId,
    } = options;

    const blockedSet = await getMutuallyBlockedUserIds(this.userRepo, currentUserId);
    const qb = this.placeRepo.createQueryBuilder('p');
    const { hasCoords, hasRadius } = applyHaversineGeoFilter(qb, 'p', lat, lng, radiusKm);

    if (city && city.trim() && !hasRadius) {
      const cleanCity = city.split('-')[0].trim();
      qb.andWhere('(p.city ILIKE :city OR p.city ILIKE :cleanCity)', {
        city: `%${city}%`,
        cleanCity: `%${cleanCity}%`,
      });
    }

    if (category && category.trim()) {
      qb.andWhere('p.category ILIKE :category', { category: `%${category}%` });
    }

    if (priceLevel && priceLevel.trim()) {
      const normalized = priceLevel.trim().toLowerCase();
      if (normalized === 'affordable') {
        qb.andWhere('p.priceLevel IN (:...affordableLevels)', {
          affordableLevels: ['free', 'budget'],
        });
      } else if (['free', 'budget', 'moderate', 'expensive'].includes(normalized)) {
        qb.andWhere('p.priceLevel = :priceLevel', { priceLevel: normalized });
      }
    }

    if (hiddenGemOnly) {
      qb.andWhere('p.isHiddenGem = true');
    }

    if (minRating !== undefined && Number.isFinite(Number(minRating)) && Number(minRating) > 0) {
      qb.andWhere('p.averageRating >= :minRating', { minRating: Number(minRating) });
    }

    if (blockedSet.size > 0) {
      qb.andWhere('(p.userId IS NULL OR p.userId NOT IN (:...blockedIds))', {
        blockedIds: Array.from(blockedSet),
      });
    }

    if (sortBy === 'rating') {
      qb.orderBy('p.averageRating', 'DESC').addOrderBy('p.ratingCount', 'DESC');
    } else if (!hasCoords) {
      qb.orderBy('p.createdAt', 'DESC');
    }

    let entities: Place[];
    let distances: Array<number | null> = [];

    if (hasCoords) {
      const rawAndEntities = await qb.getRawAndEntities();
      entities = rawAndEntities.entities;
      distances = rawAndEntities.raw.map((row) => {
        const rawDist = row?.distance;
        return rawDist !== null && rawDist !== undefined
          ? Math.round(Number(rawDist) * 10) / 10
          : null;
      });
    } else {
      entities = await qb.getMany();
    }

    let userRatingMap = new Map<string, number>();
    if (currentUserId && entities.length > 0) {
      const myRatings = await this.ratingRepo.find({
        where: {
          userId: currentUserId,
          placeId: In(entities.map((e) => e.id)),
        },
      });
      userRatingMap = new Map(myRatings.map((r) => [r.placeId, r.rating]));
    }

    return entities.map((place, idx) =>
      this.formatPlace(
        place,
        currentUserId,
        hasCoords ? distances[idx] : null,
        userRatingMap.get(place.id) ?? null,
      ),
    );
  }

  async findMyPlaces(userId: string): Promise<any[]> {
    const items = await this.placeRepo.find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
    return items.map((i) => this.formatPlace(i, userId));
  }

  async findOne(id: string, currentUserId?: string | null): Promise<any> {
    const item = await this.placeRepo.findOne({ where: { id } });
    if (!item) throw new NotFoundException('Yer/İşletme bulunamadı');
    if (currentUserId && item.userId) {
      const blockedSet = await getMutuallyBlockedUserIds(this.userRepo, currentUserId);
      if (blockedSet.has(item.userId)) {
        throw new ForbiddenException('Bu içeriğe erişim yetkiniz yok.');
      }
    }
    const existingRating = currentUserId
      ? await this.ratingRepo.findOne({ where: { placeId: id, userId: currentUserId } })
      : null;
    return this.formatPlace(item, currentUserId, null, existingRating?.rating ?? null);
  }

  private inferPriceLevel(
    explicitLevel?: 'free' | 'budget' | 'moderate' | 'expensive',
    entryFee?: string,
  ): 'free' | 'budget' | 'moderate' | 'expensive' {
    if (explicitLevel) return explicitLevel;
    const fee = (entryFee || '').toLowerCase().trim();
    if (!fee || fee.includes('ücretsiz') || fee === '0' || fee === '0 tl') return 'free';
    return 'budget';
  }

  async create(userId: string, data: CreatePlaceDto): Promise<ReturnType<Place['toObject']>> {
    const place = this.placeRepo.create({
      name: data.title || data.name || 'İsimsiz Yer',
      description: data.description ?? '',
      imageUrl: data.imageUrl ?? null,
      images: data.images || (data.imageUrl ? [data.imageUrl] : []),
      city: data.city ?? '',
      businessName: data.businessName ?? '',
      category: data.category ?? '',
      address: data.address ?? '',
      phone: data.phone ?? '',
      workingHours: data.workingHours ?? '',
      entryFee: data.entryFee ?? 'Ücretsiz',
      priceLevel: this.inferPriceLevel(data.priceLevel, data.entryFee),
      isHiddenGem: Boolean(data.isHiddenGem),
      averageRating: 0,
      ratingCount: 0,
      userId,
      likes: [],
      commentCount: 0,
      latitude: data.latitude ?? null,
      longitude: data.longitude ?? null,
    });
    const saved = await this.placeRepo.save(place);
    return saved.toObject();
  }

  async update(
    id: string,
    userId: string,
    userRole: string,
    data: UpdatePlaceDto,
  ): Promise<ReturnType<Place['toObject']>> {
    const place = await this.placeRepo.findOne({ where: { id } });
    if (!place) throw new NotFoundException('Yer/İşletme bulunamadı');

    const canEdit =
      place.userId === userId || ['admin', 'super_admin', 'moderator'].includes(userRole);
    if (!canEdit) throw new ForbiddenException('Bu yeri düzenleme yetkiniz yok');

    if (data.name !== undefined) place.name = data.name;
    else if (data.title !== undefined) place.name = data.title;
    if (data.description !== undefined) place.description = data.description;
    if (data.imageUrl !== undefined) place.imageUrl = data.imageUrl;
    if (data.images !== undefined) place.images = data.images;
    if (data.city !== undefined) place.city = data.city;
    if (data.latitude !== undefined) place.latitude = data.latitude;
    if (data.longitude !== undefined) place.longitude = data.longitude;
    if (data.businessName !== undefined) place.businessName = data.businessName;
    if (data.category !== undefined) place.category = data.category;
    if (data.address !== undefined) place.address = data.address;
    if (data.phone !== undefined) place.phone = data.phone;
    if (data.workingHours !== undefined) place.workingHours = data.workingHours;
    if (data.entryFee !== undefined) place.entryFee = data.entryFee;
    if (data.priceLevel !== undefined) place.priceLevel = data.priceLevel;
    if (data.isHiddenGem !== undefined) place.isHiddenGem = Boolean(data.isHiddenGem);

    const updated = await this.placeRepo.save(place);
    return updated.toObject();
  }

  async delete(id: string, userId: string, userRole: string): Promise<{ success: boolean }> {
    const place = await this.placeRepo.findOne({ where: { id } });
    if (!place) throw new NotFoundException('Yer/İşletme bulunamadı');

    const canDelete =
      place.userId === userId || ['admin', 'super_admin', 'moderator'].includes(userRole);
    if (!canDelete) throw new ForbiddenException('Bu yeri silme yetkiniz yok');

    await this.placeRepo.delete(id);
    return { success: true };
  }

  async ratePlace(
    placeId: string,
    userId: string,
    rating: number,
  ): Promise<{ averageRating: number; ratingCount: number; userRating: number }> {
    return this.dataSource.transaction(async (manager) => {
      const place = await manager.findOne(Place, {
        where: { id: placeId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!place) throw new NotFoundException('Yer/İşletme bulunamadı');

      let existing = await manager.findOne(PlaceRating, {
        where: { placeId, userId },
      });
      if (existing) {
        existing.rating = rating;
        await manager.save(PlaceRating, existing);
      } else {
        existing = manager.create(PlaceRating, { placeId, userId, rating });
        await manager.save(PlaceRating, existing);
      }

      const agg = await manager
        .createQueryBuilder(PlaceRating, 'r')
        .select('COALESCE(AVG(r.rating), 0)', 'avg')
        .addSelect('COUNT(r.id)', 'cnt')
        .where('r.placeId = :placeId', { placeId })
        .getRawOne<{ avg: string; cnt: string }>();

      const avg = Math.round(Number(agg?.avg || 0) * 100) / 100;
      const cnt = Number(agg?.cnt || 0);

      place.averageRating = avg;
      place.ratingCount = cnt;
      await manager.save(Place, place);

      return { averageRating: avg, ratingCount: cnt, userRating: rating };
    });
  }

  async toggleLike(id: string, userId: string): Promise<{ liked: boolean; likeCount: number }> {
    const place = await this.placeRepo.findOne({ where: { id } });
    if (!place) throw new NotFoundException('Yer/İşletme bulunamadı');

    const likes = place.likes || [];
    const index = likes.indexOf(userId);
    let liked = false;

    if (index > -1) {
      likes.splice(index, 1);
    } else {
      likes.push(userId);
      liked = true;
    }

    place.likes = likes;
    await this.placeRepo.save(place);

    return { liked, likeCount: likes.length };
  }

  async getComments(id: string, currentUserId?: string | null): Promise<any[]> {
    const blockedSet = await getMutuallyBlockedUserIds(this.userRepo, currentUserId);
    const comments = await this.commentRepo.find({
      where: { itemId: id, itemType: 'place' },
      order: { createdAt: 'DESC' },
    });

    const visibleComments = comments.filter((c) => !blockedSet.has(c.userId));
    const userIds = [...new Set(visibleComments.map((c) => c.userId))];
    const users = userIds.length > 0 ? await this.userRepo.findBy({ id: In(userIds) }) : [];
    const userMap = new Map(users.map((u) => [u.id, u]));

    return visibleComments.map((c) => {
      const u = userMap.get(c.userId);
      return {
        id: c.id,
        _id: c.id,
        text: c.text,
        createdAt: c.createdAt,
        user: u
          ? {
              id: u.id,
              _id: u.id,
              fullName: u.fullName,
              profileImage: u.avatar,
            }
          : { id: c.userId, _id: c.userId, fullName: 'Kullanıcı' },
      };
    });
  }

  async addComment(id: string, userId: string, text: string): Promise<any> {
    const place = await this.placeRepo.findOne({ where: { id } });
    if (!place) throw new NotFoundException('Yer/İşletme bulunamadı');

    const comment = this.commentRepo.create({
      itemId: id,
      itemType: 'place',
      userId,
      text,
    });
    const saved = await this.commentRepo.save(comment);

    place.commentCount = (place.commentCount || 0) + 1;
    await this.placeRepo.save(place);

    const user = await this.userRepo.findOne({ where: { id: userId } });

    return {
      id: saved.id,
      _id: saved.id,
      text: saved.text,
      createdAt: saved.createdAt,
      user: user
        ? {
            id: user.id,
            _id: user.id,
            fullName: user.fullName,
            profileImage: user.avatar,
          }
        : { id: userId, _id: userId, fullName: 'Kullanıcı' },
    };
  }
}
