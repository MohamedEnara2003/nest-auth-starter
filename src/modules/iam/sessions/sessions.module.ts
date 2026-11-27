import { Module } from '@nestjs/common';
import { SessionsController } from './sessions.controller.js';
import { SessionsService } from './sessions.service.js';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UserSessionEntity } from './entities/user-session.entity.js';
import { SessionRepository } from './repositories/session.repository.js';
import { RedisModule } from '@infrastructure/redis/redis.module.js';
import { DatabaseModule } from '@infrastructure/database/database.module.js';
import { AuthAuditModule } from '@modules/iam/auth-audit/auth-audit.module.js';
import { SessionRevocationWriter } from './services/session-revocation-writer.service.js';
import { SessionMaintenanceService } from './services/session-maintenance.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([UserSessionEntity]),
    DatabaseModule,
    RedisModule,
    AuthAuditModule,
  ],
  controllers: [SessionsController],
  providers: [
    SessionsService,
    SessionRepository,
    SessionRevocationWriter,
    SessionMaintenanceService,
  ],
  exports: [SessionsService],
})
export class SessionsModule {}
