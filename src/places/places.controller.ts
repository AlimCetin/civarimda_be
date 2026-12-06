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
import { PlacesService } from './places.service';
import { CreatePlaceDto, RatePlaceDto, UpdatePlaceDto } from './dto/place.dto';
import { AddItemCommentDto } from '../campaigns/dto/campaign.dto';

@Controller('places')
export class PlacesController {
  constructor(private placesService: PlacesService) {}

  @Get()
  @UseGuards(OptionalJwtAuthGuard)
  async findAll(
    @CurrentUser() user: User | null,
    @Query('city') city?: string,
    @Query('category') category?: string,
    @Query('lat') lat?: number,
    @Query('lng') lng?: number,
    @Query('radius') radius?: number,
    @Query('priceLevel') priceLevel?: string,
    @Query('hiddenGemOnly') hiddenGemOnly?: string,
    @Query('minRating') minRating?: number,
    @Query('sortBy') sortBy?: 'distance' | 'rating' | 'newest',
  ) {
    return this.placesService.findAll({
      city,
      category,
      lat,
      lng,
      radiusKm: radius,
      priceLevel,
      hiddenGemOnly: hiddenGemOnly === 'true',
      minRating,
      sortBy,
      currentUserId: user?.id,
    });
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async findMyPlaces(@CurrentUser() user: User) {
    return this.placesService.findMyPlaces(user.id);
  }

  @Get(':id')
  @UseGuards(OptionalJwtAuthGuard)
  async findOne(@Param('id') id: string, @CurrentUser() user: User | null) {
    return this.placesService.findOne(id, user?.id);
  }

  @Post()
  @UseGuards(JwtAuthGuard)
  async create(@Body() body: CreatePlaceDto, @CurrentUser() user: User) {
    return this.placesService.create(user.id, body);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard)
  async updatePatch(@Param('id') id: string, @Body() body: UpdatePlaceDto, @CurrentUser() user: User) {
    return this.placesService.update(id, user.id, user.role, body);
  }

  @Put(':id')
  @UseGuards(JwtAuthGuard)
  async updatePut(@Param('id') id: string, @Body() body: UpdatePlaceDto, @CurrentUser() user: User) {
    return this.placesService.update(id, user.id, user.role, body);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard)
  async delete(@Param('id') id: string, @CurrentUser() user: User) {
    return this.placesService.delete(id, user.id, user.role);
  }

  @Post(':id/like')
  @UseGuards(JwtAuthGuard)
  async toggleLike(@Param('id') id: string, @CurrentUser() user: User) {
    return this.placesService.toggleLike(id, user.id);
  }

  @Post(':id/rate')
  @UseGuards(JwtAuthGuard)
  async ratePlace(
    @Param('id') id: string,
    @Body() dto: RatePlaceDto,
    @CurrentUser() user: User,
  ) {
    return this.placesService.ratePlace(id, user.id, dto.rating);
  }

  @Get(':id/comments')
  @UseGuards(OptionalJwtAuthGuard)
  async getComments(@Param('id') id: string, @CurrentUser() user: User | null) {
    return this.placesService.getComments(id, user?.id);
  }

  @Post(':id/comments')
  @UseGuards(JwtAuthGuard)
  async addComment(
    @Param('id') id: string,
    @Body() body: AddItemCommentDto,
    @CurrentUser() user: User,
  ) {
    return this.placesService.addComment(id, user.id, body.text);
  }
}
