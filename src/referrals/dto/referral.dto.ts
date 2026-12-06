import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { ReferralRewardStatus, ReferralRewardType } from '../../entities/referral-reward.entity';

export class UpdateReferralThresholdDto {
  @IsInt()
  @Min(10)
  @Max(100000)
  threshold: number;
}

export class UpdateReferralRewardDto {
  @IsOptional()
  @IsEnum(ReferralRewardStatus)
  status?: ReferralRewardStatus;

  @IsOptional()
  @IsEnum(ReferralRewardType)
  rewardType?: ReferralRewardType;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}
