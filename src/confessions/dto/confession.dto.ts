import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ConfessionStatus } from '../../entities/confession.entity';

export class CreateConfessionDto {
  @IsString()
  @IsNotEmpty({ message: 'İtiraf metni boş olamaz.' })
  @MinLength(10, { message: 'İtiraf en az 10 karakter olmalıdır.' })
  @MaxLength(1000, { message: 'İtiraf en fazla 1000 karakter olabilir.' })
  text: string;

  @IsString()
  @IsNotEmpty({ message: 'Bölge/şehir bilgisi zorunludur.' })
  @MinLength(2)
  @MaxLength(100)
  city: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;
}

export class AddConfessionCommentDto {
  @IsString()
  @IsNotEmpty({ message: 'Yorum boş olamaz.' })
  @MinLength(2, { message: 'Yorum en az 2 karakter olmalıdır.' })
  @MaxLength(500, { message: 'Yorum en fazla 500 karakter olabilir.' })
  text: string;
}

export class ReportConfessionDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class UpdateConfessionStatusDto {
  @IsEnum(ConfessionStatus)
  status: ConfessionStatus;
}
