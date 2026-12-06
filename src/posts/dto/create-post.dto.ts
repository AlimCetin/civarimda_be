import { IsString, IsOptional, MaxLength, IsEnum } from 'class-validator';
import { PostVisibility } from '../../entities/post.entity';

export class CreatePostDto {
  @IsOptional()
  @IsString({ message: 'Image must be a valid URL' })
  image?: string;

  @IsOptional()
  @IsString({ message: 'Video must be a valid URL' })
  video?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2200, { message: 'Caption must be at most 2200 characters' })
  caption?: string;

  @IsOptional()
  isPrivate?: boolean | string;

  @IsOptional()
  @IsEnum(PostVisibility)
  visibility?: PostVisibility;

  @IsOptional()
  allowedUsers?: string[] | string;

  @IsOptional()
  hiddenFromFollowers?: string[] | string;
}
