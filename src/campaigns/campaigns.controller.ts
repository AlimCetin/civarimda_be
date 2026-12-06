import {
  Controller,
  Get,
  Post,
  Patch,
  Put,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../guards/jwt.guard';
import { OptionalJwtAuthGuard } from '../guards/optional-jwt.guard';
import { CurrentUser } from '../common/decorators/user.decorator';
import { User } from '../entities/user.entity';
import { CampaignsService } from './campaigns.service';
import {
  AddItemCommentDto,
  CreateCampaignDto,
  RedeemCampaignCodeDto,
  UpdateCampaignDto,
} from './dto/campaign.dto';

@Controller('campaigns')
export class CampaignsController {
  constructor(private campaignsService: CampaignsService) {}

  @Get()
  @UseGuards(OptionalJwtAuthGuard)
  async findAll(
    @CurrentUser() user: User | null,
    @Query('city') city?: string,
    @Query('lat') lat?: number,
    @Query('lng') lng?: number,
    @Query('radius') radius?: number,
    @Query('includeExpired') includeExpired?: string,
  ) {
    return this.campaignsService.findAll(
      city,
      lat,
      lng,
      radius,
      user?.id,
      includeExpired === 'true',
    );
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async findMyCampaigns(@CurrentUser() user: User) {
    return this.campaignsService.findMyCampaigns(user.id);
  }

  @Get('my-codes')
  @UseGuards(JwtAuthGuard)
  async getMyCodes(@CurrentUser() user: User) {
    return this.campaignsService.getMyCodes(user.id);
  }

  @Post('redeem')
  @UseGuards(JwtAuthGuard)
  async redeemCode(@Body() body: RedeemCampaignCodeDto, @CurrentUser() user: User) {
    return this.campaignsService.redeemCode(body.code, user.id, user.role);
  }

  @Get(':id/codes')
  @UseGuards(JwtAuthGuard)
  async getCampaignCodes(@Param('id') id: string, @CurrentUser() user: User) {
    return this.campaignsService.getCampaignCodes(id, user.id, user.role);
  }

  @Get(':id')
  @UseGuards(OptionalJwtAuthGuard)
  async findOne(@Param('id') id: string, @CurrentUser() user: User | null) {
    return this.campaignsService.findOne(id, user?.id);
  }

  @Post()
  @UseGuards(JwtAuthGuard)
  async create(@Body() body: CreateCampaignDto, @CurrentUser() user: User) {
    return this.campaignsService.create(user.id, body, user.role);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard)
  async updatePatch(@Param('id') id: string, @Body() body: UpdateCampaignDto, @CurrentUser() user: User) {
    return this.campaignsService.update(id, user.id, user.role, body);
  }

  @Put(':id')
  @UseGuards(JwtAuthGuard)
  async updatePut(@Param('id') id: string, @Body() body: UpdateCampaignDto, @CurrentUser() user: User) {
    return this.campaignsService.update(id, user.id, user.role, body);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard)
  async delete(@Param('id') id: string, @CurrentUser() user: User) {
    return this.campaignsService.delete(id, user.id, user.role);
  }

  @Post(':id/claim')
  @UseGuards(JwtAuthGuard)
  async claimCode(@Param('id') id: string, @CurrentUser() user: User) {
    return this.campaignsService.claimCode(id, user.id);
  }

  @Post(':id/like')
  @UseGuards(JwtAuthGuard)
  async toggleLike(@Param('id') id: string, @CurrentUser() user: User) {
    return this.campaignsService.toggleLike(id, user.id);
  }

  @Get(':id/comments')
  @UseGuards(OptionalJwtAuthGuard)
  async getComments(@Param('id') id: string, @CurrentUser() user: User | null) {
    return this.campaignsService.getComments(id, user?.id);
  }

  @Post(':id/comments')
  @UseGuards(JwtAuthGuard)
  async addComment(
    @Param('id') id: string,
    @Body() body: AddItemCommentDto,
    @CurrentUser() user: User,
  ) {
    return this.campaignsService.addComment(id, user.id, body.text);
  }
}
