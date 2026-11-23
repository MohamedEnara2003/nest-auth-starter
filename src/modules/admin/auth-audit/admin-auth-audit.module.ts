import { Module } from '@nestjs/common';
import { AuditModule } from '@modules/audit/audit.module.js';
import { AdminAuthAuditController } from './admin-auth-audit.controller.js';
import { AdminAuthAuditService } from './admin-auth-audit.service.js';

@Module({
  imports: [AuditModule],
  controllers: [AdminAuthAuditController],
  providers: [AdminAuthAuditService],
})
export class AdminAuthAuditModule {}
