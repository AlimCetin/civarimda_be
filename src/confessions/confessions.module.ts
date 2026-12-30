import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Confession } from '../entities/confession.entity';
import { ConfessionComment } from '../entities/confession-comment.entity';
import { User } from '../entities/user.entity';
import { Report } from '../entities/report.entity';
import { SecurityAuditLog } from '../entities/security-audit-log.entity';
import { ActivityLog } from '../entities/activity-log.entity';
import { ConfessionsController } from './confessions.controller';
import { ConfessionsService } from './confessions.service';
import { ModeratorGuard } from '../common/guards/moderator.guard';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Confession,
      ConfessionComment,
      User,
      Report,
      SecurityAuditLog,
      ActivityLog,
    ]),
  ],
  controllers: [ConfessionsController],
  providers: [ConfessionsService, ModeratorGuard],
  exports: [ConfessionsService],
})
export class ConfessionsModule {}
