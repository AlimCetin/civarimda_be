import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  AfterLoad,
} from 'typeorm';

export enum ConfessionStatus {
  ACTIVE = 'active',
  HIDDEN_BY_REPORTS = 'hidden_by_reports',
  REMOVED = 'removed',
}

@Entity('confessions')
@Index(['city', 'status', 'createdAt'])
@Index(['userId', 'createdAt'])
export class Confession {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /**
   * Sunucu içi yetki/limit/engelleme amaçlı saklanır; API yanıtlarında istemciye ASLA döndürülmez.
   */
  @Column({ type: 'varchar', length: 64 })
  userId: string;

  @Column({ type: 'varchar', length: 64 })
  authorHash: string;

  @Column({ type: 'text' })
  text: string;

  @Column({ type: 'varchar', length: 100 })
  city: string;

  @Column({ type: 'double precision', nullable: true, default: null })
  latitude: number | null;

  @Column({ type: 'double precision', nullable: true, default: null })
  longitude: number | null;

  @Column({ type: 'text', array: true, default: '{}' })
  likes: string[];

  @Column({ type: 'int', default: 0 })
  commentCount: number;

  @Column({ type: 'int', default: 0 })
  reportCount: number;

  @Column({ type: 'text', array: true, default: '{}' })
  reportedBy: string[];

  @Column({ type: 'varchar', length: 32, default: ConfessionStatus.ACTIVE })
  status: ConfessionStatus;

  @Column({ type: 'boolean', default: false })
  isHidden: boolean;

  @Column({ type: 'timestamp with time zone', nullable: true, default: null })
  deletedAt: Date | null;

  @CreateDateColumn({ type: 'timestamp with time zone' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamp with time zone' })
  updatedAt: Date;

  @AfterLoad()
  normalizeArrays() {
    if (!this.likes) this.likes = [];
    if (!this.reportedBy) this.reportedBy = [];
  }
}
