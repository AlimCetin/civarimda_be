import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

export enum ReferralRewardType {
  FREE_AD_CREDIT = 'free_ad_credit',
  CASH_PAYOUT = 'cash_payout',
}

export enum ReferralRewardStatus {
  GRANTED = 'granted',
  PENDING_PAYOUT = 'pending_payout',
  PAID = 'paid',
}

@Entity('referral_rewards')
@Index(['businessUserId', 'milestoneReached'], { unique: true })
export class ReferralReward {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 64 })
  businessUserId: string;

  @Column({ type: 'varchar', length: 64 })
  referralCodeId: string;

  @Column({ type: 'int' })
  milestoneReached: number;

  @Column({ type: 'varchar', length: 32, default: ReferralRewardType.FREE_AD_CREDIT })
  rewardType: ReferralRewardType;

  @Column({ type: 'varchar', length: 32, default: ReferralRewardStatus.GRANTED })
  status: ReferralRewardStatus;

  @Column({ type: 'varchar', length: 64, nullable: true, default: null })
  adPurchaseId: string | null;

  @Column({ type: 'varchar', length: 300, default: '' })
  note: string;

  @CreateDateColumn({ type: 'timestamp with time zone' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamp with time zone' })
  updatedAt: Date;
}
