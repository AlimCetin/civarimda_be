import { IsInt, IsOptional, Max, Min } from 'class-validator';

export class UpdateFreeAdPolicyDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  durationDays?: number;

  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(1000000)
  maxImpressions?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  limitPerBusiness?: number;
}
