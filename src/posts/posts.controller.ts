import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  BadRequestException,
  ParseIntPipe,
  DefaultValuePipe,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { PostsService } from './posts.service';
import { JwtAuthGuard } from '../guards/jwt.guard';
import { NotBlockedGuard } from '../common/guards/not-blocked.guard';
import { CurrentUser } from '../common/decorators/user.decorator';
import { User } from '../entities/user.entity';
import { PostVisibility } from '../entities/post.entity';
import { CreatePostDto } from './dto/create-post.dto';
import { AddCommentDto } from './dto/add-comment.dto';
import { UpdateVisibilityDto } from './dto/update-visibility.dto';
import { isValidId } from '../common/utils/id.util';
import { multerConfig } from '../config/multer.config';
import { verifyFileMagicBytes } from '../common/utils/file-signature.util';
import {
  extractMp4DurationSeconds,
  MAX_SHORT_VIDEO_SECONDS,
} from '../common/utils/video-metadata.util';
import { StorageService } from '../common/storage/storage.service';
import * as fs from 'fs';

function parseStringArrayInput(input?: string[] | string): string[] {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input.map((v) => String(v).trim()).filter(Boolean);
  }
  const trimmed = String(input).trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean);
      }
    } catch {
      // JSON değilse virgülle ayırmaya düş
    }
  }
  return trimmed
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

@Controller('posts')
@UseGuards(JwtAuthGuard)
export class PostsController {
  constructor(
    private postsService: PostsService,
    private readonly storageService: StorageService,
  ) {}

  private validateUploadedMediaFile(file: Express.Multer.File) {
    if (!verifyFileMagicBytes(file.path, file.mimetype)) {
      fs.unlink(file.path, () => {});
      throw new BadRequestException('Dosya içeriği bildirilen dosya türüyle uyuşmuyor.');
    }

    if (file.mimetype.startsWith('video/')) {
      const durationSec = extractMp4DurationSeconds(file.path);
      if (durationSec !== null && durationSec > MAX_SHORT_VIDEO_SECONDS) {
        fs.unlink(file.path, () => {});
        throw new BadRequestException(
          `Kısa videolar en fazla 30 saniye olabilir (yüklenen video: ${Math.ceil(durationSec)} sn).`,
        );
      }
    }
  }

  @Post('upload-media')
  @UseInterceptors(FileInterceptor('file', multerConfig))
  async uploadMedia(@UploadedFile() file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('Dosya sağlanmadı veya geçersiz dosya türü.');
    }
    this.validateUploadedMediaFile(file);

    const stored = await this.storageService.uploadMulterFile(file);
    return {
      url: stored.url,
      provider: stored.provider,
      mediaType: file.mimetype.startsWith('video/') ? 'video' : 'image',
    };
  }

  @Post()
  @UseInterceptors(FileInterceptor('file', multerConfig))
  async create(
    @UploadedFile() file: Express.Multer.File,
    @Body() body: CreatePostDto,
    @CurrentUser() user: User,
  ) {
    let imageUrl = body.image;
    let videoUrl = body.video;

    // Inline base64 görseller DB varchar(500) sınırını taşır; istemci /posts/upload-media veya multipart kullanmalıdır
    if (imageUrl && imageUrl.startsWith('data:')) {
      throw new BadRequestException(
        'Görseller base64 olarak gönderilemez. Lütfen önce /posts/upload-media veya multipart yükleme kullanın.',
      );
    }

    if (file) {
      this.validateUploadedMediaFile(file);
      const stored = await this.storageService.uploadMulterFile(file);
      if (file.mimetype.startsWith('image/')) {
        imageUrl = stored.url;
      } else {
        videoUrl = stored.url;
      }
    }

    const isPrivate = body.isPrivate === true || body.isPrivate === 'true';
    const hiddenFromFollowers = parseStringArrayInput(body.hiddenFromFollowers);
    const allowedUsers = parseStringArrayInput(body.allowedUsers);

    return this.postsService.create(
      user.id,
      imageUrl,
      body.caption || '',
      isPrivate,
      hiddenFromFollowers,
      videoUrl,
      body.visibility as PostVisibility | undefined,
      allowedUsers,
    );
  }

  @Get(':postId/likes')
  async getLikes(
    @Param('postId') postId: string,
    @CurrentUser() user: User,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    if (!isValidId(postId)) {
      throw new BadRequestException('Invalid post ID format');
    }
    return this.postsService.getLikes(postId, user.id, page, limit);
  }

  @Get('feed')
  async getFeed(
    @CurrentUser() user: User,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('city') city?: string,
  ) {
    return this.postsService.getFeed(user.id, page, limit, city);
  }

  @Get('user/:userId')
  @UseGuards(NotBlockedGuard)
  async getUserPosts(
    @Param('userId') userId: string,
    @CurrentUser() user: User,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    if (userId === 'current-user-id' || userId === 'me') {
      return this.postsService.getUserPosts(user.id, user.id, page, limit);
    }

    if (!isValidId(userId)) {
      throw new BadRequestException('Invalid user ID format');
    }

    return this.postsService.getUserPosts(userId, user.id, page, limit);
  }

  @Post(':postId/like')
  async like(@Param('postId') postId: string, @CurrentUser() user: User) {
    return this.postsService.like(postId, user.id);
  }

  @Delete(':postId/like')
  async unlike(@Param('postId') postId: string, @CurrentUser() user: User) {
    return this.postsService.unlike(postId, user.id);
  }

  @Get(':postId/comments')
  async getComments(
    @Param('postId') postId: string,
    @CurrentUser() user: User,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.postsService.getComments(postId, user.id, page, limit);
  }

  @Post(':postId/comments')
  async addComment(
    @Param('postId') postId: string,
    @Body() body: AddCommentDto,
    @CurrentUser() user: User,
  ) {
    return this.postsService.addComment(postId, user.id, body.text);
  }

  @Post(':postId/save')
  async savePost(@Param('postId') postId: string, @CurrentUser() user: User) {
    return this.postsService.savePost(postId, user.id);
  }

  @Delete(':postId/save')
  async unsavePost(@Param('postId') postId: string, @CurrentUser() user: User) {
    return this.postsService.unsavePost(postId, user.id);
  }

  @Get('saved')
  async getSavedPosts(
    @CurrentUser() user: User,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.postsService.getSavedPosts(user.id, page, limit);
  }

  @Get(':postId/share')
  async getPostForShare(@Param('postId') postId: string, @CurrentUser() user: User) {
    return this.postsService.sharePost(postId, user.id, '');
  }

  @Get(':postId')
  async getPost(@Param('postId') postId: string, @CurrentUser() user: User) {
    if (!isValidId(postId)) {
      throw new BadRequestException('Invalid post ID format');
    }
    return this.postsService.getPostById(postId, user.id);
  }

  @Post(':postId/hide')
  async hidePost(@Param('postId') postId: string, @CurrentUser() user: User) {
    if (!isValidId(postId)) {
      throw new BadRequestException('Invalid post ID format');
    }
    return this.postsService.hidePost(postId, user.id);
  }

  @Post(':postId/unhide')
  async unhidePost(@Param('postId') postId: string, @CurrentUser() user: User) {
    if (!isValidId(postId)) {
      throw new BadRequestException('Invalid post ID format');
    }
    return this.postsService.unhidePost(postId, user.id);
  }

  @Put(':postId/visibility')
  async updateVisibility(
    @Param('postId') postId: string,
    @Body() body: UpdateVisibilityDto,
    @CurrentUser() user: User,
  ) {
    if (!isValidId(postId)) {
      throw new BadRequestException('Invalid post ID format');
    }
    return this.postsService.updateVisibility(postId, user.id, body);
  }

  @Delete(':postId')
  async deletePost(@Param('postId') postId: string, @CurrentUser() user: User) {
    if (!isValidId(postId)) {
      throw new BadRequestException('Invalid post ID format');
    }
    return this.postsService.deletePost(postId, user.id);
  }
}
