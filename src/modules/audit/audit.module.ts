import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CryptoModule } from '@infrastructure/crypto/crypto.module.js';
import { DatabaseModule } from '@infrastructure/database/database.module.js';
import { RedisModule } from '@infrastructure/redis/redis.module.js';
import { AuthAuditLogEntity } from './entities/auth-audit-log.entity.js';
import { AuthAuditListener } from './listeners/auth-audit.listener.js';
import { AuthAuditLogRepository } from './repositories/auth-audit-log.repository.js';
import { AuditContextEnricher } from './services/audit-context-enricher.service.js';
import { AuditMetadataSanitizer } from './services/audit-metadata-sanitizer.service.js';
import { AuthAuditMaintenanceService } from './services/auth-audit-maintenance.service.js';
import { AuthAuditService } from './services/auth-audit.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([AuthAuditLogEntity]),
    DatabaseModule,
    CryptoModule,
    RedisModule,
  ],
  providers: [
    AuthAuditLogRepository,
    AuditMetadataSanitizer,
    AuditContextEnricher,
    AuthAuditService,
    AuthAuditListener,
    AuthAuditMaintenanceService,
  ],
  exports: [AuthAuditService, AuthAuditLogRepository],
})
export class AuditModule {}
