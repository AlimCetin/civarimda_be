import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { NewsCategory, NewsScope } from '../../entities/regional-news.entity';

/**
 * Bölgesel haber ve önemli duyuru oluşturma DTO'su.
 */
export class CreateNewsDto {
  @IsString()
  @IsNotEmpty({ message: 'Haber/duyuru başlığı zorunludur.' })
  @MaxLength(255)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  summary?: string;

  @IsString()
  @IsNotEmpty({ message: 'İçerik zorunludur.' })
  @MaxLength(10000)
  content: string;

  @IsOptional()
  @IsEnum(NewsCategory)
  category?: NewsCategory;

  @IsOptional()
  @IsEnum(NewsScope)
  scope?: NewsScope;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  imageUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  sourceUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  sourceName?: string | null;

  @IsOptional()
  @IsBoolean()
  isPinned?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsDateString()
  expiresAt?: string | null;
}


/**
 * Bölgesel haber ve önemli duyuru güncelleme DTO'su.
 */
export class UpdateNewsDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  summary?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(10000)
  content?: string;

  @IsOptional()
  @IsEnum(NewsCategory)
  category?: NewsCategory;

  @IsOptional()
  @IsEnum(NewsScope)
  scope?: NewsScope;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  imageUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  sourceUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  sourceName?: string | null;

  @IsOptional()
  @IsBoolean()
  isPinned?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsDateString()
  expiresAt?: string | null;
}



export class CreateNewsSourceDto {
  @IsString()
  @IsNotEmpty({ message: 'Kaynak adı zorunludur.' })
  @MaxLength(150)
  name: string;

  @IsString()
  @IsNotEmpty({ message: 'RSS URL adresi zorunludur.' })
  @MaxLength(1000)
  feedUrl: string;

  @IsOptional()
  @IsEnum(NewsScope)
  scope?: NewsScope;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string | null;

  @IsOptional()
  @IsEnum(NewsCategory)
  category?: NewsCategory;
}

export class ScrapeNewsDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;
}
