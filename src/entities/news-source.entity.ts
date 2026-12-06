import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';
import { NewsCategory, NewsScope } from './regional-news.entity';

@Entity('news_sources')
@Index(['isActive'])
export class NewsSource {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ type: 'varchar', length: 1000, unique: true })
  feedUrl: string;

  @Column({ type: 'varchar', length: 32, default: NewsScope.NATIONAL })
  scope: NewsScope;

  @Column({ type: 'varchar', length: 100, nullable: true, default: null })
  city: string | null;

  @Column({ type: 'varchar', length: 32, default: NewsCategory.NEWS })
  category: NewsCategory;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  @Column({ type: 'timestamp with time zone', nullable: true, default: null })
  lastFetchedAt: Date | null;

  @Column({ type: 'varchar', length: 300, nullable: true, default: null })
  lastError: string | null;

  @Column({ type: 'int', default: 0 })
  fetchedCount: number;

  @CreateDateColumn({ type: 'timestamp with time zone' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamp with time zone' })
  updatedAt: Date;
}
