import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Put,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../guards/jwt.guard';
import { AdminGuard } from '../common/guards/admin.guard';
import { CurrentUser } from '../common/decorators/user.decorator';
import { User } from '../entities/user.entity';
import { ReferralsService } from './referrals.service';
import { UpdateReferralRewardDto, UpdateReferralThresholdDto } from './dto/referral.dto';

@Controller('referrals')
export class ReferralsController {
  constructor(private readonly referralsService: ReferralsService) {}

  @Get('my-qr')
  @UseGuards(JwtAuthGuard)
  async getMyQr(@CurrentUser() user: User) {
    return this.referralsService.getMyBusinessQrDashboard(user.id);
  }

  @Get('my-qr/poster')
  @UseGuards(JwtAuthGuard)
  async getMyPoster(@CurrentUser() user: User, @Res() res: Response) {
    const record = await this.referralsService.getOrCreateBusinessCode(user.id);
    const html = await this.referralsService.buildPrintablePosterHtml(record.code);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  }

  @Get('admin/overview')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async getAdminOverview() {
    return this.referralsService.getAdminOverview();
  }

  @Put('admin/threshold')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async updateThreshold(@Body() dto: UpdateReferralThresholdDto) {
    return this.referralsService.updateRewardThreshold(dto.threshold);
  }

  @Patch('admin/rewards/:id')
  @UseGuards(JwtAuthGuard, AdminGuard)
  async updateReward(@Param('id') id: string, @Body() dto: UpdateReferralRewardDto) {
    return this.referralsService.updateRewardAdmin(id, dto);
  }
}
