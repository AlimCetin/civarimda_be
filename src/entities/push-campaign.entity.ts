import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from 'typeorm';

@Entity('push_campaigns')
@Index(['createdAt'])
@Index(['sentByAdminId', 'createdAt'])
export class PushCampaign {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 100 })
  title: string;

  @Column({ type: 'varchar', length: 500 })
  body: string;

  @Column({ type: 'varchar', length: 32, default: 'all' })
  audience: string;

  @Column({ type: 'varchar', length: 100, nullable: true, default: null })
  targetCity: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true, default: null })
  targetUserId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, default: null })
  targetEmail: string | null;

  @Column({ type: 'varchar', length: 50, default: 'home' })
  targetScreen: string;

  @Column({ type: 'int', default: 0 })
  totalTargetTokens: number;

  @Column({ type: 'int', default: 0 })
  sentCount: number;

  @Column({ type: 'int', default: 0 })
  failedCount: number;

  @Column({ type: 'varchar', length: 64 })
  sentByAdminId: string;

  @Column({ type: 'varchar', length: 150, default: '' })
  sentByAdminName: string;

  @CreateDateColumn({ type: 'timestamp with time zone' })
  createdAt: Date;
}
