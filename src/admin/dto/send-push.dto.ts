import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export type PushAudienceType = 'all' | 'city' | 'business' | 'individual' | 'single_user';

export class PreviewPushDto {
  @IsIn(['all', 'city', 'business', 'individual', 'single_user'])
  audience: PushAudienceType;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  targetCity?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  targetEmail?: string;
}

export class SendPushDto extends PreviewPushDto {
  @IsString()
  @IsNotEmpty({ message: 'Bildirim başlığı zorunludur.' })
  @MaxLength(100, { message: 'Başlık en fazla 100 karakter olabilir.' })
  title: string;

  @IsString()
  @IsNotEmpty({ message: 'Bildirim metni zorunludur.' })
  @MaxLength(500, { message: 'Bildirim metni en fazla 500 karakter olabilir.' })
  body: string;

  @IsOptional()
  @IsIn(['home', 'discounts', 'news', 'appointments'])
  targetScreen?: 'home' | 'discounts' | 'news' | 'appointments';
}
