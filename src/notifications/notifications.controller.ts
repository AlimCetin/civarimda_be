import {
  Controller,
  Get,
  Put,
  Post,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  ParseIntPipe,
  DefaultValuePipe,
  BadRequestException,
} from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { JwtAuthGuard } from '../guards/jwt.guard';
import { CurrentUser } from '../common/decorators/user.decorator';
import { User } from '../entities/user.entity';

@Controller('notifications')
@UseGuards(JwtAuthGuard)
export class NotificationsController {
  constructor(private notificationsService: NotificationsService) {}

  @Post('device-token')
  async registerDeviceToken(
    @CurrentUser() user: User,
    @Body() body: { token?: string; platform?: string; deviceId?: string },
  ) {
    const token = body?.token?.trim();
    if (!token) {
      throw new BadRequestException('Cihaz bildirim tokenı zorunludur.');
    }
    return this.notificationsService.registerDeviceToken({
      userId: user.id,
      token,
      platform: body?.platform?.trim() || 'android',
      deviceId: body?.deviceId?.trim() || null,
    });
  }

  @Delete('device-token')
  async unregisterDeviceToken(
    @CurrentUser() user: User,
    @Body() body?: { token?: string },
    @Query('token') queryToken?: string,
  ) {
    const token = (body?.token || queryToken || '').trim() || undefined;
    await this.notificationsService.unregisterDeviceToken(user.id, token);
    return { message: 'Device token unregistered' };
  }

  @Get('unread/count')
  async getUnreadCount(@CurrentUser() user: User) {
    const count = await this.notificationsService.getUnreadCount(user.id);
    return { count };
  }

  @Get()
  async getNotifications(
    @CurrentUser() user: User,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.notificationsService.getUserNotifications(user.id, page, limit);
  }

  @Put(':id/read')
  async markAsRead(@Param('id') id: string, @CurrentUser() user: User) {
    await this.notificationsService.markAsRead(id, user.id);
    return { message: 'Marked as read' };
  }

  @Put('read-all')
  async markAllAsRead(@CurrentUser() user: User) {
    await this.notificationsService.markAllAsRead(user.id);
    return { message: 'All marked as read' };
  }
}

