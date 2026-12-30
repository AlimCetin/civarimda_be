import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../guards/jwt.guard';
import { ModeratorGuard } from '../common/guards/moderator.guard';
import { CurrentUser } from '../common/decorators/user.decorator';
import { User } from '../entities/user.entity';
import { ConfessionStatus } from '../entities/confession.entity';
import { ConfessionsService } from './confessions.service';
import {
  AddConfessionCommentDto,
  CreateConfessionDto,
  ReportConfessionDto,
  UpdateConfessionStatusDto,
} from './dto/confession.dto';

@Controller('confessions')
@UseGuards(JwtAuthGuard)
export class ConfessionsController {
  constructor(private readonly confessionsService: ConfessionsService) {}

  @Get('rules')
  async getRules(@CurrentUser() user: User) {
    return this.confessionsService.getRulesAndQuota(user.id);
  }

  @Get('me')
  async getMyConfessions(
    @CurrentUser() user: User,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number = 20,
  ) {
    return this.confessionsService.findMyConfessions(user.id, page, limit);
  }

  @Get('admin/all')
  @UseGuards(ModeratorGuard)
  async getAllAdmin(
    @Query('status') status?: ConfessionStatus,
    @Query('city') city?: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('limit', new DefaultValuePipe(25), ParseIntPipe) limit: number = 25,
  ) {
    return this.confessionsService.getAllForAdmin(status, city, page, limit);
  }

  @Patch('admin/:id/status')
  @UseGuards(ModeratorGuard)
  async updateStatusAdmin(
    @Param('id') id: string,
    @Body() dto: UpdateConfessionStatusDto,
  ) {
    return this.confessionsService.updateStatusAdmin(id, dto.status);
  }

  @Post('admin/:id/moderate-author')
  @UseGuards(ModeratorGuard)
  async moderateConfessionAuthor(
    @Param('id') id: string,
    @Body()
    body: {
      action: 'confession_lock' | 'confession_unlock' | 'account_ban' | 'account_unban';
      durationHours?: number;
      reason?: string;
    },
    @CurrentUser() admin: User,
  ) {
    return this.confessionsService.moderateAuthorAdmin({
      confessionId: id,
      action: body.action,
      durationHours: body.durationHours,
      reason: body.reason,
      adminId: admin.id,
    });
  }

  @Post('admin/users/:userId/moderate')
  @UseGuards(ModeratorGuard)
  async moderateUserConfessionAccess(
    @Param('userId') userId: string,
    @Body()
    body: {
      action: 'confession_lock' | 'confession_unlock' | 'account_ban' | 'account_unban';
      durationHours?: number;
      reason?: string;
    },
    @CurrentUser() admin: User,
  ) {
    return this.confessionsService.moderateAuthorAdmin({
      targetUserId: userId,
      action: body.action,
      durationHours: body.durationHours,
      reason: body.reason,
      adminId: admin.id,
    });
  }

  @Get()
  async findAll(
    @CurrentUser() user: User,
    @Query('city') city?: string,
    @Query('lat') lat?: number,
    @Query('lng') lng?: number,
    @Query('radius') radius?: number,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number = 20,
  ) {
    return this.confessionsService.findAll(user.id, city, lat, lng, radius, page, limit);
  }

  @Post()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async create(@Body() dto: CreateConfessionDto, @CurrentUser() user: User) {
    return this.confessionsService.create(user.id, dto);
  }

  @Get(':id')
  async findOne(@Param('id') id: string, @CurrentUser() user: User) {
    return this.confessionsService.findOne(id, user.id);
  }

  @Post(':id/like')
  async like(@Param('id') id: string, @CurrentUser() user: User) {
    return this.confessionsService.toggleLike(id, user.id);
  }

  @Get(':id/comments')
  async getComments(
    @Param('id') id: string,
    @CurrentUser() user: User,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number = 20,
  ) {
    return this.confessionsService.getComments(id, user.id, page, limit);
  }

  @Post(':id/comments')
  async addComment(
    @Param('id') id: string,
    @Body() dto: AddConfessionCommentDto,
    @CurrentUser() user: User,
  ) {
    return this.confessionsService.addComment(id, user.id, dto.text);
  }

  @Post(':id/report')
  async report(
    @Param('id') id: string,
    @Body() dto: ReportConfessionDto,
    @CurrentUser() user: User,
  ) {
    return this.confessionsService.reportConfession(id, user.id, dto.reason);
  }

  @Post(':id/block-author')
  async blockAuthor(@Param('id') id: string, @CurrentUser() user: User) {
    return this.confessionsService.blockConfessionAuthor(id, user.id);
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @CurrentUser() user: User) {
    return this.confessionsService.deleteConfession(id, user.id, user.role);
  }
}
