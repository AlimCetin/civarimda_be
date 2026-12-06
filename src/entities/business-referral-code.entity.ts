import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

@Entity('business_referral_codes')
@Index(['businessUserId'], { unique: true })
@Index(['code'], { unique: true })
export class BusinessReferralCode {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 64, unique: true })
  businessUserId: string;

  @Column({ type: 'varchar', length: 32, unique: true })
  code: string;

  @Column({ type: 'varchar', length: 150 })
  businessName: string;

  @Column({ type: 'varchar', length: 100, default: '' })
  city: string;

  @Column({ type: 'int', default: 0 })
  scanCount: number;

  @Column({ type: 'int', default: 0 })
  registeredUserCount: number;

  @Column({ type: 'int', default: 0 })
  verifiedUserCount: number;

  @Column({ type: 'int', default: 0 })
  flaggedFraudCount: number;

  @Column({ type: 'int', default: 0 })
  rewardedMilestones: number;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  @CreateDateColumn({ type: 'timestamp with time zone' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamp with time zone' })
  updatedAt: Date;
}
