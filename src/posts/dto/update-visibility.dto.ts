import { IsOptional, IsBoolean, IsArray, IsString, IsEnum } from 'class-validator';
import { PostVisibility } from '../../entities/post.entity';

export class UpdateVisibilityDto {
  @IsOptional()
  @IsBoolean()
  isPrivate?: boolean;

  @IsOptional()
  @IsBoolean()
  isHidden?: boolean;

  @IsOptional()
  @IsEnum(PostVisibility)
  visibility?: PostVisibility;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedUsers?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  hiddenFromFollowers?: string[];
}
