import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RegionalNews } from '../entities/regional-news.entity';
import { NewsSource } from '../entities/news-source.entity';
import { User } from '../entities/user.entity';
import { ModeratorGuard } from '../common/guards/moderator.guard';
import { NewsController } from './news.controller';
import { NewsService } from './news.service';
import { NewsScraperService } from './news-scraper.service';

@Module({
  imports: [TypeOrmModule.forFeature([RegionalNews, NewsSource, User])],
  controllers: [NewsController],
  providers: [NewsService, NewsScraperService, ModeratorGuard],
  exports: [NewsService, NewsScraperService],
})
export class NewsModule {}
