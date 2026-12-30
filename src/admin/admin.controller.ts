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
  ParseIntPipe,
  DefaultValuePipe,
} from '@nestjs/common';
import { JwtAuthGuard } from '../guards/jwt.guard';
import { AdminGuard } from '../common/guards/admin.guard';
import { ModeratorGuard } from '../common/guards/moderator.guard';
import { CurrentUser } from '../common/decorators/user.decorator';
import { User } from '../entities/user.entity';
import { AdminService } from './admin.service';
import { BanUserDto } from './dto/ban-user.dto';
import { ChangeRoleDto } from './dto/change-role.dto';
import { PreviewPushDto, SendPushDto } from './dto/send-push.dto';
import { ActivityType } from '../entities/activity-log.entity';
import { SecurityEventType } from '../entities/security-audit-log.entity';
import { StorageService } from '../common/storage/storage.service';

@Controller('admin')
export class AdminController {
  constructor(
    private adminService: AdminService,
    private readonly storageService: StorageService,
  ) {}

  @Get('storage-quota')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async getStorageQuota() {
    return this.storageService.getQuotaStatus(false);
  }

  @Post('storage-quota/sync')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async syncStorageQuota() {
    return this.storageService.getQuotaStatus(true);
  }

  @Get('dashboard')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async getDashboard() {
    return this.adminService.getDashboardStatistics();
  }

  @Get('users')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async getUsers(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number = 20,
    @Query('search') search?: string,
    @Query('role') role?: string,
    @Query('isBanned') isBanned?: string,
  ) {
    const isBannedBool = isBanned === 'true' ? true : isBanned === 'false' ? false : undefined;
    return this.adminService.getUsers(page, limit, search, role, isBannedBool);
  }

  @Get('users/:id')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async getUserById(@Param('id') id: string) {
    return this.adminService.getUserById(id);
  }

  @Post('users/:id/ban')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async banUser(
    @Param('id') id: string,
    @Body() banUserDto: BanUserDto,
    @CurrentUser() admin: User,
  ) {
    return this.adminService.banUser(id, admin.id, banUserDto);
  }

  @Post('users/:id/unban')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async unbanUser(@Param('id') id: string, @CurrentUser() admin: User) {
    return this.adminService.unbanUser(id, admin.id);
  }

  @Post('users/:id/unlock')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async unlockUser(@Param('id') id: string, @CurrentUser() admin: User) {
    return this.adminService.unlockUser(id, admin.id);
  }

  @Post('users/:id/warn')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async warnUser(
    @Param('id') id: string,
    @Body() body: { reason?: string },
    @CurrentUser() admin: User,
  ) {
    return this.adminService.warnUser(id, admin.id, body.reason);
  }

  @Put('users/:id/role')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async changeUserRole(
    @Param('id') id: string,
    @Body() changeRoleDto: ChangeRoleDto,
    @CurrentUser() admin: User,
  ) {
    return this.adminService.changeUserRole(id, admin.id, changeRoleDto);
  }

  @Delete('posts/:id')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async deletePost(
    @Param('id') id: string,
    @Body() body: { reason?: string },
    @CurrentUser() admin: User,
  ) {
    return this.adminService.deletePost(id, admin.id, body.reason);
  }

  @Get('activity-logs')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async getActivityLogs(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number = 20,
    @Query('adminId') adminId?: string,
    @Query('activityType') activityType?: ActivityType,
  ) {
    return this.adminService.getActivityLogs(page, limit, adminId, activityType);
  }

  @Get('security-logs')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async getSecurityLogs(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('limit', new DefaultValuePipe(30), ParseIntPipe) limit: number = 30,
    @Query('eventType') eventType?: SecurityEventType,
    @Query('email') email?: string,
    @Query('ipAddress') ipAddress?: string,
  ) {
    return this.adminService.getSecurityLogs(page, limit, eventType, email, ipAddress);
  }

  @Get('notifications/stats')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async getPushStats() {
    return this.adminService.getAdminPushStats();
  }

  @Get('notifications/history')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async getPushHistory(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number = 20,
  ) {
    return this.adminService.getAdminPushHistory(page, limit);
  }

  @Post('notifications/preview-count')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async previewPushCount(@Body() dto: PreviewPushDto) {
    return this.adminService.previewAdminPushCount(dto);
  }

  @Post('notifications/send')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async sendAdminPush(@Body() dto: SendPushDto, @CurrentUser() admin: User) {
    return this.adminService.sendAdminPush(dto, admin);
  }

  @Get('businesses')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async getBusinesses(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number = 20,
    @Query('search') search?: string,
    @Query('verified') verified?: string,
    @Query('city') city?: string,
    @Query('category') category?: string,
  ) {
    const verifiedBool =
      verified === 'true' ? true : verified === 'false' ? false : undefined;
    return this.adminService.getBusinesses({
      page,
      limit,
      search,
      verified: verifiedBool,
      city,
      category,
    });
  }

  @Post('businesses/:id/verify')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async verifyBusiness(
    @Param('id') id: string,
    @Body() body: { verified?: boolean },
    @CurrentUser() admin: User,
  ) {
    return this.adminService.setBusinessVerification(id, Boolean(body?.verified), admin.id);
  }

  @Post('users/:id/message')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async sendMessageToUser(
    @Param('id') id: string,
    @Body() body: { title?: string; message?: string },
    @CurrentUser() admin: User,
  ) {
    return this.adminService.sendMessageToUser(id, admin, body);
  }

  @Delete('users/:id')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async deleteUser(
    @Param('id') id: string,
    @Body() body: { reason?: string },
    @CurrentUser() admin: User,
  ) {
    return this.adminService.deleteUser(id, admin, body?.reason);
  }

  @Get('messages/history')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async getAdminMessagesHistory(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('limit', new DefaultValuePipe(25), ParseIntPipe) limit: number = 25,
  ) {
    return this.adminService.getAdminMessagesHistory(page, limit);
  }
}

