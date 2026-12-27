import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  BeforeInsert,
  BeforeUpdate,
} from 'typeorm';
import * as bcrypt from 'bcryptjs';

@Entity('user_credentials')
@Index(['userId'], { unique: true })
@Index(['email'], { unique: true })
@Index(['googleId'], { unique: true })
export class UserCredentials {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 64, unique: true })
  userId: string;

  @Column({ type: 'varchar', length: 255, unique: true })
  email: string;

  @Column({ type: 'varchar', length: 255, nullable: true, default: null, select: false })
  password: string | null;

  @Column({ type: 'varchar', length: 128, nullable: true, default: null, select: false })
  googleId: string | null;

  @Column({ type: 'varchar', length: 32, default: 'local' })
  authProvider: string;

  @Column({ type: 'varchar', length: 500, nullable: true, default: null, select: false })
  refreshToken: string | null;

  @Column({ type: 'int', default: 0 })
  failedLoginAttempts: number;

  @Column({ type: 'timestamp with time zone', nullable: true, default: null })
  lockedUntil: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true, default: null })
  lastFailedLoginAt: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true, default: null })
  lastLoginAt: Date | null;

  @Column({ type: 'varchar', length: 100, nullable: true, default: null })
  lastLoginIp: string | null;

  @Column({ type: 'int', default: 1 })
  tokenVersion: number;

  @CreateDateColumn({ type: 'timestamp with time zone' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamp with time zone' })
  updatedAt: Date;

  @BeforeInsert()
  async hashPasswordOnInsert() {
    if (this.password && !this.password.startsWith('$2a$') && !this.password.startsWith('$2b$')) {
      this.password = await bcrypt.hash(this.password, 12);
    }
  }

  @BeforeUpdate()
  async hashPasswordOnUpdate() {
    if (this.password && !this.password.startsWith('$2a$') && !this.password.startsWith('$2b$')) {
      this.password = await bcrypt.hash(this.password, 12);
    }
  }

  async comparePassword(candidatePassword: string): Promise<boolean> {
    if (!this.password) {
      return false;
    }
    return bcrypt.compare(candidatePassword, this.password);
  }
}
