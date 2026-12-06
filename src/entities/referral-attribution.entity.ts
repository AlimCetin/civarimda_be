import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from 'typeorm';

export enum ReferralAttributionStatus {
  VERIFIED = 'verified',
  FLAGGED_FRAUD = 'flagged_fraud',
}

@Entity('referral_attributions')
@Index(['referredUserId'], { unique: true })
@Index(['businessUserId', 'createdAt'])
@Index(['ipAddress', 'createdAt'])
export class ReferralAttribution {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 64 })
  referralCodeId: string;

  @Column({ type: 'varchar', length: 64 })
  businessUserId: string;

  @Column({ type: 'varchar', length: 64, unique: true })
  referredUserId: string;

  @Column({ type: 'varchar', length: 32 })
  codeUsed: string;

  @Column({ type: 'varchar', length: 120, nullable: true, default: null })
  deviceFingerprint: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true, default: null })
  ipAddress: string | null;

  @Column({ type: 'varchar', length: 32, default: ReferralAttributionStatus.VERIFIED })
  status: ReferralAttributionStatus;

  @Column({ type: 'varchar', length: 255, nullable: true, default: null })
  flagReason: string | null;

  @CreateDateColumn({ type: 'timestamp with time zone' })
  createdAt: Date;
}
