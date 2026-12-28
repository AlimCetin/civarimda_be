import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, In, IsNull } from 'typeorm';
import { Post, PostVisibility } from '../entities/post.entity';
import { Comment } from '../entities/comment.entity';
import { Notification } from '../entities/notification.entity';
import { User } from '../entities/user.entity';
import { Ad, AdScope, AdStatus } from '../entities/ad.entity';
import { RedisService } from '../common/redis/redis.service';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { isValidId } from '../common/utils/id.util';
import { getMutuallyBlockedUserIds } from '../common/utils/block.util';

@Injectable()
export class PostsService {
  constructor(
    @InjectRepository(Post) private postRepository: Repository<Post>,
    @InjectRepository(Comment) private commentRepository: Repository<Comment>,
    @InjectRepository(Notification) private notificationRepository: Repository<Notification>,
    @InjectRepository(User) private userRepository: Repository<User>,
    @InjectRepository(Ad) private adRepository: Repository<Ad>,
    private readonly redisService: RedisService,
    private readonly dataSource: DataSource,
    @Optional() private readonly storageService?: StorageService,
    @Optional() private readonly notificationsService?: NotificationsService,
  ) {}

  /**
   * Gönderi görünürlük enum'u ile eski `isPrivate` / `hiddenFromFollowers` alanlarını tutarlı şekilde normalize eder.
   */
  private resolveVisibilityState(params: {
    visibility?: PostVisibility;
    isPrivate?: boolean;
    allowedUsers?: string[];
    hiddenFromFollowers?: string[];
  }): {
    visibility: PostVisibility;
    isPrivate: boolean;
    allowedUsers: string[];
    hiddenFromFollowers: string[];
  } {
    const allowedUsers = Array.from(new Set((params.allowedUsers || []).filter(Boolean)));
    const hiddenFromFollowers = Array.from(
      new Set((params.hiddenFromFollowers || []).filter(Boolean)),
    );

    let visibility = params.visibility;
    if (!visibility) {
      if (allowedUsers.length > 0) {
        visibility = PostVisibility.SELECTED_USERS;
      } else if (params.isPrivate) {
        visibility =
          hiddenFromFollowers.length > 0
            ? PostVisibility.EXCLUDED_FOLLOWERS
            : PostVisibility.FOLLOWERS;
      } else {
        visibility = PostVisibility.PUBLIC;
      }
    }

    if (visibility === PostVisibility.PUBLIC) {
      return {
        visibility,
        isPrivate: false,
        allowedUsers: [],
        hiddenFromFollowers: [],
      };
    }

    if (visibility === PostVisibility.SELECTED_USERS) {
      return {
        visibility,
        isPrivate: true,
        allowedUsers,
        hiddenFromFollowers: [],
      };
    }

    if (visibility === PostVisibility.EXCLUDED_FOLLOWERS) {
      return {
        visibility,
        isPrivate: true,
        allowedUsers: [],
        hiddenFromFollowers,
      };
    }

    // PostVisibility.FOLLOWERS
    return {
      visibility: PostVisibility.FOLLOWERS,
      isPrivate: true,
      allowedUsers: [],
      hiddenFromFollowers: [],
    };
  }

  /**
   * Bir kullanıcının gönderiyi görüp göremeyeceğini (engelleme + gizlilik + allowlist + blocklist) doğrular.
   */
  private canUserViewPost(
    post: Post,
    postOwner: User | null,
    viewerId: string,
    isFollowingOverride?: boolean,
  ): boolean {
    if (post.userId === viewerId) return true;
    if (post.isHidden) return false;

    const visibility =
      post.visibility ||
      (post.isPrivate
        ? post.hiddenFromFollowers?.length
          ? PostVisibility.EXCLUDED_FOLLOWERS
          : PostVisibility.FOLLOWERS
        : PostVisibility.PUBLIC);

    if (visibility === PostVisibility.PUBLIC) {
      return true;
    }

    if (visibility === PostVisibility.SELECTED_USERS) {
      return (post.allowedUsers || []).includes(viewerId);
    }

    const isFollowing =
      isFollowingOverride !== undefined
        ? isFollowingOverride
        : Boolean(postOwner?.followers?.includes(viewerId));

    if (!isFollowing) return false;

    if (
      visibility === PostVisibility.EXCLUDED_FOLLOWERS ||
      (post.hiddenFromFollowers && post.hiddenFromFollowers.length > 0)
    ) {
      return !(post.hiddenFromFollowers || []).includes(viewerId);
    }

    return true;
  }

  /**
   * Tüm gönderi alt uçları (beğeni, yorum, kaydetme, paylaşma, detay) için merkezi erişim ve engelleme kontrolü.
   */
  private async assertCanAccessPost(postId: string, currentUserId: string): Promise<{ post: Post; postOwner: User | null }> {
    if (!isValidId(postId)) {
      throw new BadRequestException('Invalid post ID format');
    }

    const post = await this.postRepository.findOne({
      where: { id: postId, deletedAt: IsNull() },
    });
    if (!post) {
      throw new NotFoundException('Post not found');
    }

    if (currentUserId === post.userId) {
      const postOwner = await this.userRepository.findOne({
        where: { id: post.userId, deletedAt: IsNull() },
      });
      return { post, postOwner };
    }

    const [postOwner, currentUser] = await Promise.all([
      this.userRepository.findOne({ where: { id: post.userId, deletedAt: IsNull() } }),
      this.userRepository.findOne({ where: { id: currentUserId, deletedAt: IsNull() } }),
    ]);

    if (!postOwner) {
      throw new NotFoundException('Post owner not found');
    }

    if (postOwner.blockedUsers?.includes(currentUserId)) {
      throw new ForbiddenException('You are blocked by this user');
    }
    if (currentUser?.blockedUsers?.includes(post.userId)) {
      throw new ForbiddenException('You have blocked this user');
    }

    if (post.isHidden) {
      throw new NotFoundException('Post not found');
    }

    if (!this.canUserViewPost(post, postOwner, currentUserId)) {
      throw new ForbiddenException('Bu gönderiyi görüntüleme yetkiniz yok.');
    }

    return { post, postOwner };
  }

  async create(
    userId: string,
    image: string | undefined,
    caption: string,
    isPrivate: boolean = false,
    hiddenFromFollowers: string[] = [],
    video?: string,
    visibility?: PostVisibility,
    allowedUsers: string[] = [],
  ) {
    if (!image && !video) {
      throw new BadRequestException('Either image or video is required');
    }

    const resolved = this.resolveVisibilityState({
      visibility,
      isPrivate,
      allowedUsers,
      hiddenFromFollowers,
    });

    if (
      resolved.visibility === PostVisibility.SELECTED_USERS &&
      resolved.allowedUsers.length === 0
    ) {
      throw new BadRequestException('Seçili kişiler görünürlüğü için en az bir kişi seçmelisiniz.');
    }

    const post = this.postRepository.create({
      userId,
      image: image || null,
      video: video || null,
      caption: caption || '',
      likes: [],
      commentCount: 0,
      isHidden: false,
      isPrivate: resolved.isPrivate,
      visibility: resolved.visibility,
      allowedUsers: resolved.allowedUsers,
      hiddenFromFollowers: resolved.hiddenFromFollowers,
    });

    await this.postRepository.save(post);
    await this.invalidateAuthorAndFollowersFeedCache(userId);

    return {
      ...post,
      id: post.id,
      _id: post.id,
    };
  }

  async getLikes(postId: string, currentUserId: string, page: number = 1, limit: number = 20) {
    const { post } = await this.assertCanAccessPost(postId, currentUserId);
    const blockedSet = await getMutuallyBlockedUserIds(this.userRepository, currentUserId);

    const visibleLikeIds = (post.likes || []).filter((id) => !blockedSet.has(id));
    const skip = (page - 1) * limit;
    const maxLimit = Math.min(limit, 50);
    const pagedIds = visibleLikeIds.slice(skip, skip + maxLimit);

    if (pagedIds.length === 0) {
      return {
        users: [],
        pagination: {
          page,
          limit: maxLimit,
          hasMore: false,
        },
      };
    }

    const users = await this.userRepository.find({
      where: { id: In(pagedIds), deletedAt: IsNull() },
      select: ['id', 'fullName', 'avatar'],
    });

    const idToUser = new Map(users.map((u) => [u.id, u]));
    const orderedUsers = pagedIds
      .map((id) => {
        const u = idToUser.get(id);
        if (!u) return null;
        return {
          id: u.id,
          _id: u.id,
          username: u.fullName || '',
          fullName: u.fullName || '',
          avatar: u.avatar || null,
        };
      })
      .filter(Boolean);

    return {
      users: orderedUsers,
      pagination: {
        page,
        limit: maxLimit,
        hasMore: skip + maxLimit < visibleLikeIds.length,
      },
    };
  }

  async getFeed(userId: string, page: number = 1, limit: number = 20, city?: string) {
    const normalizedCity = (city || '').trim().toLowerCase();
    const cacheKey = `feed:${userId}:${page}:${limit}:${normalizedCity || 'all'}`;

    const cached = await this.redisService.get(cacheKey);
    if (cached) {
      return JSON.parse(cached);
    }

    const user = await this.userRepository.findOne({
      where: { id: userId, deletedAt: IsNull() },
    });
    if (!user) throw new NotFoundException('User not found');

    const blockedSet = await getMutuallyBlockedUserIds(this.userRepository, userId);

    const following = [...(user.following || []), userId];
    let finalFollowing = following.filter((id) => !blockedSet.has(id));
    if (finalFollowing.length === 0) {
      finalFollowing = [userId];
    }

    const skip = (page - 1) * limit;
    const maxLimit = Math.min(limit, 50);

    // Takip edilenlerin gönderileri + kullanıcının özellikle allowedUsers içine eklendiği gönderiler
    const qb = this.postRepository
      .createQueryBuilder('post')
      .where('post.deletedAt IS NULL')
      .andWhere(
        '(post.userId IN (:...following) OR (post.visibility = :selectedVis AND :userId = ANY(post.allowedUsers)))',
        {
          following: finalFollowing,
          selectedVis: PostVisibility.SELECTED_USERS,
          userId,
        },
      )
      .andWhere('(post.isHidden = false OR post.userId = :userId)', { userId });

    if (blockedSet.size > 0) {
      qb.andWhere('post.userId NOT IN (:...blockedIds)', {
        blockedIds: Array.from(blockedSet),
      });
    }

    const posts = await qb
      .orderBy('post.createdAt', 'DESC')
      .skip(skip)
      .take(maxLimit)
      .getMany();

    const savedPosts = user.savedPosts || [];
    const followingSet = new Set(finalFollowing);

    const filteredPosts = posts.filter((post) => {
      if (blockedSet.has(post.userId)) return false;
      return this.canUserViewPost(post, null, userId, followingSet.has(post.userId));
    });

    const authorIds = Array.from(new Set(filteredPosts.map((p) => p.userId)));
    let authorMap = new Map<string, User>();
    if (authorIds.length > 0) {
      const authors = await this.userRepository.find({
        where: { id: In(authorIds) },
        select: ['id', 'fullName', 'avatar'],
      });
      authorMap = new Map(authors.map((a) => [a.id, a]));
    }

    const formattedPosts = filteredPosts.map((post) => {
      const author = authorMap.get(post.userId);
      return {
        id: post.id,
        _id: post.id,
        type: 'post',
        userId: post.userId,
        user: {
          id: post.userId,
          _id: post.userId,
          username: author?.fullName || '',
          fullName: author?.fullName || '',
          avatar: author?.avatar || null,
        },
        image: post.image,
        video: post.video || undefined,
        caption: post.caption || '',
        likeCount: post.likes?.length || 0,
        commentCount: post.commentCount || 0,
        isLiked: post.likes?.includes(userId) || false,
        isSaved: savedPosts.includes(post.id),
        visibility: post.visibility,
        createdAt: post.createdAt,
      };
    });

    // Bölgesel + Ulusal aktif reklamları şehir filtresiyle getir
    let activeAds: Ad[] = [];
    try {
      const now = new Date();
      // Süresi veya gösterim kotası dolmuş reklamları otomatik pasife çek
      await this.adRepository
        .createQueryBuilder()
        .update(Ad)
        .set({ status: AdStatus.EXPIRED })
        .where('status = :active', { active: AdStatus.ACTIVE })
        .andWhere(
          '(endDate < :now OR (maxImpressions > 0 AND impressionCount >= maxImpressions))',
          { now },
        )
        .execute();

      const adQb = this.adRepository
        .createQueryBuilder('ad')
        .where('ad.status = :status', { status: AdStatus.ACTIVE })
        .andWhere('ad.startDate <= :now AND ad.endDate >= :now', { now })
        .andWhere('(ad.maxImpressions = 0 OR ad.impressionCount < ad.maxImpressions)');

      if (city && city.trim()) {
        const cleanCity = city.split('-')[0].trim();
        adQb.andWhere(
          '(ad.scope = :national OR ad.city IS NULL OR ad.city ILIKE :city OR ad.city ILIKE :cleanCity)',
          {
            national: AdScope.NATIONAL,
            city: `%${city.trim()}%`,
            cleanCity: `%${cleanCity}%`,
          },
        );
      } else {
        // Şehir bilgisi gelmediyse sadece ulusal reklamları göster (bölgesel reklamlar yanlış şehirde görünmesin)
        adQb.andWhere('(ad.scope = :national OR ad.city IS NULL)', {
          national: AdScope.NATIONAL,
        });
      }

      activeAds = await adQb.orderBy('ad.createdAt', 'DESC').getMany();
    } catch (error) {
      console.error('Error fetching ads:', error);
    }

    const AD_INTERVAL = 5;
    const result: any[] = [];
    let adIndex = 0;

    for (let i = 0; i < formattedPosts.length; i++) {
      result.push(formattedPosts[i]);

      if ((i + 1) % AD_INTERVAL === 0 && activeAds.length > 0) {
        const ad = activeAds[adIndex % activeAds.length];
        result.push({
          id: ad.id,
          _id: ad.id,
          type: 'ad',
          title: ad.title,
          description: ad.description,
          mediaUrl: ad.mediaUrl,
          linkUrl: ad.linkUrl,
          adType: ad.type,
          scope: ad.scope,
          city: ad.city,
          createdAt: ad.createdAt,
        });
        adIndex++;
      }
    }

    const feedResult = {
      posts: result,
      pagination: {
        page,
        limit: maxLimit,
        hasMore: posts.length === maxLimit,
      },
    };

    // Reklam kotasının hızla güncellenmesi için kısa cache TTL (60 sn)
    await this.redisService.set(cacheKey, JSON.stringify(feedResult), 60);
    return feedResult;
  }

  async invalidateFeedCache(userId: string): Promise<void> {
    try {
      const keys = await this.redisService.keys(`feed:${userId}:*`);
      if (keys.length > 0) {
        await this.redisService.mdel(keys);
      }
    } catch (error) {
      console.error('Error invalidating feed cache:', error);
    }
  }

  async invalidateAuthorAndFollowersFeedCache(authorId: string): Promise<void> {
    try {
      await this.invalidateFeedCache(authorId);
      const author = await this.userRepository.findOne({
        where: { id: authorId },
        select: ['id', 'followers'],
      });
      const followerIds = (author?.followers || []).slice(0, 200);
      await Promise.all(followerIds.map((fid) => this.invalidateFeedCache(fid)));
    } catch (error) {
      console.error('Error invalidating followers feed cache:', error);
    }
  }

  async getUserPosts(userId: string, currentUserId?: string, page: number = 1, limit: number = 20) {
    if (!isValidId(userId)) {
      throw new BadRequestException('Invalid user ID format');
    }

    const [postOwner, currentUser] = await Promise.all([
      this.userRepository.findOne({
        where: { id: userId, deletedAt: IsNull() },
      }),
      currentUserId && currentUserId !== userId
        ? this.userRepository.findOne({
            where: { id: currentUserId, deletedAt: IsNull() },
          })
        : Promise.resolve(null),
    ]);

    if (currentUserId && currentUserId !== userId) {
      if (!postOwner) {
        throw new NotFoundException('User not found');
      }
      if (postOwner.blockedUsers?.includes(currentUserId)) {
        throw new ForbiddenException('You are blocked by this user');
      }
      if (currentUser?.blockedUsers?.includes(userId)) {
        throw new ForbiddenException('You have blocked this user');
      }
    }

    const skip = (page - 1) * limit;
    const maxLimit = Math.min(limit, 50);

    const query = this.postRepository
      .createQueryBuilder('post')
      .where('post.userId = :userId', { userId })
      .andWhere('post.deletedAt IS NULL');

    if (currentUserId !== userId) {
      query.andWhere('post.isHidden = false');
    }

    const posts = await query.orderBy('post.createdAt', 'DESC').skip(skip).take(maxLimit).getMany();

    let filteredPosts = posts;
    if (currentUserId && currentUserId !== userId) {
      const isFollowing = postOwner?.followers?.includes(currentUserId) || false;
      filteredPosts = posts.filter((post) =>
        this.canUserViewPost(post, postOwner, currentUserId, isFollowing),
      );
    }

    const savedPosts: string[] = currentUserId
      ? (currentUserId === userId ? postOwner?.savedPosts : currentUser?.savedPosts) || []
      : [];

    return {
      posts: filteredPosts.map((post) => ({
        id: post.id,
        _id: post.id,
        userId: post.userId,
        user: {
          id: post.userId,
          _id: post.userId,
          username: postOwner?.fullName || '',
          fullName: postOwner?.fullName || '',
          avatar: postOwner?.avatar || null,
        },
        image: post.image,
        video: post.video || undefined,
        caption: post.caption || '',
        likeCount: post.likes?.length || 0,
        commentCount: post.commentCount || 0,
        isLiked: currentUserId ? post.likes?.includes(currentUserId) || false : false,
        isSaved: currentUserId ? savedPosts.includes(post.id) : false,
        visibility: post.visibility,
        createdAt: post.createdAt,
      })),
      pagination: {
        page,
        limit: maxLimit,
        hasMore: posts.length === maxLimit,
      },
    };
  }

  async getPostById(postId: string, currentUserId: string) {
    const { post } = await this.assertCanAccessPost(postId, currentUserId);

    const [currentUser, author] = await Promise.all([
      this.userRepository.findOne({ where: { id: currentUserId, deletedAt: IsNull() } }),
      this.userRepository.findOne({
        where: { id: post.userId },
        select: ['id', 'fullName', 'avatar'],
      }),
    ]);

    const savedPosts = currentUser?.savedPosts || [];
    const isOwner = currentUserId === post.userId;

    return {
      id: post.id,
      _id: post.id,
      userId: post.userId,
      user: {
        id: post.userId,
        _id: post.userId,
        username: author?.fullName || '',
        fullName: author?.fullName || '',
        avatar: author?.avatar || null,
      },
      image: post.image,
      video: post.video || undefined,
      caption: post.caption || '',
      likeCount: post.likes?.length || 0,
      commentCount: post.commentCount || 0,
      isLiked: post.likes?.includes(currentUserId) || false,
      isSaved: savedPosts.includes(post.id),
      isHidden: post.isHidden || false,
      isPrivate: post.isPrivate || false,
      visibility: post.visibility,
      allowedUsers: isOwner ? post.allowedUsers || [] : [],
      hiddenFromFollowers: isOwner ? post.hiddenFromFollowers || [] : [],
      createdAt: post.createdAt,
    };
  }

  async like(postId: string, userId: string) {
    const { post } = await this.assertCanAccessPost(postId, userId);

    const isLiked = post.likes?.includes(userId) || false;
    if (!isLiked) {
      post.likes = [...(post.likes || []), userId];
      await this.postRepository.save(post);

      if (post.userId !== userId) {
        const notification = this.notificationRepository.create({
          userId: post.userId,
          fromUserId: userId,
          type: 'like',
          postId: postId,
        });
        await this.notificationRepository.save(notification);

        const cacheKey = `notification:unread:${post.userId}`;
        const cached = await this.redisService.get(cacheKey);
        if (cached !== null) {
          await this.redisService.incr(cacheKey);
          await this.redisService.expire(cacheKey, 60);
        } else {
          await this.redisService.set(cacheKey, '1', 60);
        }

        this.notificationsService
          ?.sendPushToUser(post.userId, {
            title: 'Yeni Beğeni',
            body: 'Gönderin beğenildi.',
            data: { type: 'like', postId },
          })
          .catch(() => {});
      }
      return { message: 'Liked' };
    }
    return { message: 'Already liked' };
  }

  async unlike(postId: string, userId: string) {
    const { post } = await this.assertCanAccessPost(postId, userId);

    const isLiked = post.likes?.includes(userId) || false;
    if (isLiked) {
      post.likes = (post.likes || []).filter((id) => id !== userId);
      await this.postRepository.save(post);
      return { message: 'Unliked' };
    }
    return { message: 'Already unliked' };
  }

  async getComments(postId: string, currentUserId: string, page: number = 1, limit: number = 20) {
    await this.assertCanAccessPost(postId, currentUserId);
    const blockedSet = await getMutuallyBlockedUserIds(this.userRepository, currentUserId);

    const skip = (page - 1) * limit;
    const maxLimit = Math.min(limit, 50);

    const qb = this.commentRepository
      .createQueryBuilder('c')
      .where('c.postId = :postId', { postId })
      .andWhere('c.deletedAt IS NULL');

    if (blockedSet.size > 0) {
      qb.andWhere('c.userId NOT IN (:...blockedIds)', {
        blockedIds: Array.from(blockedSet),
      });
    }

    const comments = await qb
      .orderBy('c.createdAt', 'DESC')
      .skip(skip)
      .take(maxLimit)
      .getMany();

    const userIds = Array.from(new Set(comments.map((c) => c.userId)));
    let userMap = new Map<string, User>();
    if (userIds.length > 0) {
      const users = await this.userRepository.find({
        where: { id: In(userIds) },
        select: ['id', 'fullName', 'avatar'],
      });
      userMap = new Map(users.map((u) => [u.id, u]));
    }

    return {
      comments: comments.map((comment) => {
        const u = userMap.get(comment.userId);
        return {
          id: comment.id,
          _id: comment.id,
          userId: comment.userId,
          user: {
            id: comment.userId,
            _id: comment.userId,
            username: u?.fullName || '',
            fullName: u?.fullName || '',
            avatar: u?.avatar || null,
          },
          text: comment.text || '',
          createdAt: comment.createdAt,
        };
      }),
      pagination: {
        page,
        limit: maxLimit,
        hasMore: comments.length === maxLimit,
      },
    };
  }

  async addComment(postId: string, userId: string, text: string) {
    const { post } = await this.assertCanAccessPost(postId, userId);

    const comment = this.commentRepository.create({ postId, userId, text });
    await this.commentRepository.save(comment);

    post.commentCount = (post.commentCount || 0) + 1;
    await this.postRepository.save(post);

    if (post.userId !== userId) {
      const notification = this.notificationRepository.create({
        userId: post.userId,
        fromUserId: userId,
        type: 'comment',
        postId: postId,
      });
      await this.notificationRepository.save(notification);

      const cacheKey = `notification:unread:${post.userId}`;
      const cached = await this.redisService.get(cacheKey);
      if (cached !== null) {
        await this.redisService.incr(cacheKey);
        await this.redisService.expire(cacheKey, 60);
      } else {
        await this.redisService.set(cacheKey, '1', 60);
      }
    }

    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: ['id', 'fullName', 'avatar'],
    });

    if (post.userId !== userId) {
      const actorName = user?.fullName || 'Bir kullanıcı';
      this.notificationsService
        ?.sendPushToUser(post.userId, {
          title: 'Yeni Yorum',
          body: `${actorName} gönderine yorum yaptı.`,
          data: { type: 'comment', postId },
        })
        .catch(() => {});
    }

    return {
      id: comment.id,
      _id: comment.id,
      userId,
      user: {
        id: userId,
        _id: userId,
        username: user?.fullName || '',
        fullName: user?.fullName || '',
        avatar: user?.avatar || null,
      },
      text: comment.text,
      createdAt: comment.createdAt,
    };
  }

  async savePost(postId: string, userId: string) {
    await this.assertCanAccessPost(postId, userId);

    const user = await this.userRepository.findOne({
      where: { id: userId, deletedAt: IsNull() },
    });
    if (!user) throw new NotFoundException('User not found');

    if (!user.savedPosts?.includes(postId)) {
      user.savedPosts = [...(user.savedPosts || []), postId];
      await this.userRepository.save(user);
    }

    return { message: 'Post saved' };
  }

  async unsavePost(postId: string, userId: string) {
    const user = await this.userRepository.findOne({
      where: { id: userId, deletedAt: IsNull() },
    });
    if (!user) throw new NotFoundException('User not found');

    user.savedPosts = (user.savedPosts || []).filter((id) => id !== postId);
    await this.userRepository.save(user);

    return { message: 'Post unsaved' };
  }

  async getSavedPosts(userId: string, page: number = 1, limit: number = 20) {
    const user = await this.userRepository.findOne({
      where: { id: userId, deletedAt: IsNull() },
    });
    if (!user) throw new NotFoundException('User not found');

    const savedPostIds = user.savedPosts || [];
    if (savedPostIds.length === 0) {
      return {
        posts: [],
        pagination: {
          page,
          limit,
          total: 0,
          totalPages: 0,
          hasMore: false,
        },
      };
    }

    const skip = (page - 1) * limit;
    const maxLimit = Math.min(limit, 50);

    const posts = await this.postRepository.find({
      where: { id: In(savedPostIds), deletedAt: IsNull() },
      order: { createdAt: 'DESC' },
      skip,
      take: maxLimit,
    });

    const blockedSet = await getMutuallyBlockedUserIds(this.userRepository, userId);
    const postOwnerIds = Array.from(new Set(posts.map((p) => p.userId)));

    let authorMap = new Map<string, User>();
    if (postOwnerIds.length > 0) {
      const authors = await this.userRepository.find({
        where: { id: In(postOwnerIds), deletedAt: IsNull() },
        select: ['id', 'fullName', 'avatar', 'followers'],
      });
      authorMap = new Map(authors.map((a) => [a.id, a]));
    }

    const filteredPosts = posts.filter((post) => {
      if (blockedSet.has(post.userId)) return false;
      const owner = authorMap.get(post.userId) || null;
      return this.canUserViewPost(post, owner, userId);
    });

    const formattedPosts = filteredPosts.map((post) => {
      const author = authorMap.get(post.userId);
      return {
        id: post.id,
        _id: post.id,
        userId: post.userId,
        user: {
          id: post.userId,
          _id: post.userId,
          username: author?.fullName || '',
          fullName: author?.fullName || '',
          avatar: author?.avatar || null,
        },
        image: post.image,
        video: post.video || undefined,
        caption: post.caption || '',
        likeCount: post.likes?.length || 0,
        commentCount: post.commentCount || 0,
        isLiked: post.likes?.includes(userId) || false,
        isSaved: true,
        isHidden: post.isHidden || false,
        isPrivate: post.isPrivate || false,
        visibility: post.visibility,
        hiddenFromFollowers: post.userId === userId ? post.hiddenFromFollowers || [] : [],
        createdAt: post.createdAt,
      };
    });

    const total = savedPostIds.length;
    const totalPages = Math.ceil(total / limit);

    return {
      posts: formattedPosts,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasMore: page < totalPages,
      },
    };
  }

  async hidePost(postId: string, userId: string) {
    const post = await this.postRepository.findOne({
      where: { id: postId, deletedAt: IsNull() },
    });
    if (!post) throw new NotFoundException('Post not found');

    if (post.userId !== userId) {
      throw new ForbiddenException('You can only hide your own posts');
    }

    post.isHidden = true;
    await this.postRepository.save(post);
    await this.invalidateAuthorAndFollowersFeedCache(userId);
    return { message: 'Post hidden successfully' };
  }

  async unhidePost(postId: string, userId: string) {
    const post = await this.postRepository.findOne({
      where: { id: postId, deletedAt: IsNull() },
    });
    if (!post) throw new NotFoundException('Post not found');

    if (post.userId !== userId) {
      throw new ForbiddenException('You can only unhide your own posts');
    }

    post.isHidden = false;
    await this.postRepository.save(post);
    await this.invalidateAuthorAndFollowersFeedCache(userId);
    return { message: 'Post unhidden successfully' };
  }

  async deletePost(postId: string, userId: string) {
    const post = await this.postRepository.findOne({
      where: { id: postId, deletedAt: IsNull() },
    });
    if (!post) throw new NotFoundException('Post not found');

    if (post.userId !== userId) {
      throw new ForbiddenException('You can only delete your own posts');
    }

    const deletedAt = new Date();

    await this.dataSource.transaction(async (manager) => {
      await manager.update(Comment, { postId, deletedAt: IsNull() }, { deletedAt });
      await manager.update(Notification, { postId, deletedAt: IsNull() }, { deletedAt });
      post.deletedAt = deletedAt;
      await manager.save(Post, post);
    });

    // R2 / disk 10 GB kotasından yer açmak için silinen gönderinin medyalarını temizle
    if (this.storageService) {
      await Promise.all([
        this.storageService.deleteStoredMediaByUrl(post.image).catch(() => {}),
        this.storageService.deleteStoredMediaByUrl(post.video).catch(() => {}),
      ]);
    }

    await this.invalidateAuthorAndFollowersFeedCache(userId);
    return { message: 'Post deleted successfully' };
  }

  async updateVisibility(
    postId: string,
    userId: string,
    payload: {
      isPrivate?: boolean;
      isHidden?: boolean;
      visibility?: PostVisibility;
      allowedUsers?: string[];
      hiddenFromFollowers?: string[];
    },
  ) {
    const post = await this.postRepository.findOne({
      where: { id: postId, deletedAt: IsNull() },
    });
    if (!post) throw new NotFoundException('Post not found');

    if (post.userId !== userId) {
      throw new ForbiddenException('You can only update your own posts');
    }

    if (typeof payload.isHidden === 'boolean') {
      post.isHidden = payload.isHidden;
    }

    if (
      payload.visibility !== undefined ||
      typeof payload.isPrivate === 'boolean' ||
      Array.isArray(payload.allowedUsers) ||
      Array.isArray(payload.hiddenFromFollowers)
    ) {
      const resolved = this.resolveVisibilityState({
        visibility: payload.visibility,
        isPrivate: typeof payload.isPrivate === 'boolean' ? payload.isPrivate : post.isPrivate,
        allowedUsers: Array.isArray(payload.allowedUsers) ? payload.allowedUsers : post.allowedUsers,
        hiddenFromFollowers: Array.isArray(payload.hiddenFromFollowers)
          ? payload.hiddenFromFollowers
          : post.hiddenFromFollowers,
      });

      if (
        resolved.visibility === PostVisibility.SELECTED_USERS &&
        resolved.allowedUsers.length === 0
      ) {
        throw new BadRequestException('Seçili kişiler görünürlüğü için en az bir kişi seçmelisiniz.');
      }

      post.visibility = resolved.visibility;
      post.isPrivate = resolved.isPrivate;
      post.allowedUsers = resolved.allowedUsers;
      post.hiddenFromFollowers = resolved.hiddenFromFollowers;
    }

    await this.postRepository.save(post);
    await this.invalidateAuthorAndFollowersFeedCache(userId);

    return {
      message: 'Visibility updated',
      update: {
        isPrivate: post.isPrivate,
        isHidden: post.isHidden,
        visibility: post.visibility,
        allowedUsers: post.allowedUsers,
        hiddenFromFollowers: post.hiddenFromFollowers,
      },
    };
  }

  async sharePost(postId: string, userId: string, _receiverId: string) {
    const { post } = await this.assertCanAccessPost(postId, userId);

    return {
      postId: post.id,
      image: post.image,
      video: post.video || undefined,
      caption: post.caption,
    };
  }
}
