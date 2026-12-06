import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from 'typeorm';

export enum SecurityEventType {
  LOGIN_SUCCESS = 'login_success',
  LOGIN_FAILED = 'login_failed',
  ACCOUNT_LOCKED = 'account_locked',
  ACCOUNT_UNLOCKED = 'account_unlocked',
  IP_RATE_LIMITED = 'ip_rate_limited',
  BANNED_LOGIN_ATTEMPT = 'banned_login_attempt',
  PASSWORD_CHANGED = 'password_changed',
  PASSWORD_CHANGE_FAILED = 'password_change_failed',
  LOGOUT = 'logout',
  TOKEN_REFRESH_FAILED = 'token_refresh_failed',
}

@Entity('security_audit_logs')
@Index(['eventType', 'createdAt'])
@Index(['email', 'createdAt'])
@Index(['ipAddress', 'createdAt'])
@Index(['userId', 'createdAt'])
@Index(['createdAt'])
export class SecurityAuditLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 60 })
  eventType: SecurityEventType;

  @Column({ type: 'varchar', length: 64, nullable: true, default: null })
  userId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, default: null })
  email: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true, default: null })
  ipAddress: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true, default: null })
  userAgent: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true, default: null })
  reason: string | null;

  @Column({ type: 'int', nullable: true, default: null })
  attemptCount: number | null;

  @Column({ type: 'jsonb', default: '{}' })
  metadata: Record<string, any>;

  @CreateDateColumn({ type: 'timestamp with time zone' })
  createdAt: Date;
}
