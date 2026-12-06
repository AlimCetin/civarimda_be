import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  Param,
  ParseBoolPipe,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../guards/jwt.guard';
import { ModeratorGuard } from '../common/guards/moderator.guard';
import { CurrentUser } from '../common/decorators/user.decorator';
import { User } from '../entities/user.entity';
import { NewsCategory, NewsScope } from '../entities/regional-news.entity';
import { NewsService } from './news.service';
import { NewsScraperService } from './news-scraper.service';
import {
  CreateNewsDto,
  CreateNewsSourceDto,
  ScrapeNewsDto,
  UpdateNewsDto,
} from './dto/news.dto';

@Controller('news')
export class NewsController {
  constructor(
    private readonly newsService: NewsService,
    private readonly scraperService: NewsScraperService,
  ) {}

  @Get('sources')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async listSources() {
    return this.scraperService.listSources();
  }

  @Post('sources')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async createSource(@Body() dto: CreateNewsSourceDto) {
    return this.scraperService.createSource(dto);
  }

  @Delete('sources/:id')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async deleteSource(@Param('id', ParseUUIDPipe) id: string) {
    return this.scraperService.deleteSource(id);
  }

  @Post('scrape-now')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async scrapeNow(@Body() dto: ScrapeNewsDto) {
    return this.scraperService.scrapeAllNow(dto?.city);
  }

  @Get()
  async findAll(
    @Query('city') city?: string,
    @Query('scope') scope?: NewsScope,
    @Query('category') category?: NewsCategory,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number = 20,
    @Query('includeInactive', new DefaultValuePipe(false), ParseBoolPipe)
    includeInactive: boolean = false,
  ) {
    return this.newsService.findAll(city, scope, category, page, limit, includeInactive);
  }

  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.newsService.findOne(id);
  }

  @Post()
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async create(@Body() dto: CreateNewsDto, @CurrentUser() user: User) {
    return this.newsService.create(user.id, dto);
  }

  @Put(':id')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateNewsDto) {
    return this.newsService.update(id, dto);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, ModeratorGuard)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.newsService.remove(id);
  }
}
