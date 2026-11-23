import { Module } from '@nestjs/common';
import { AdminAuthAuditModule } from './modules/auth-audit/admin-auth-audit.module.js';

@Module({
  imports: [AdminAuthAuditModule],
  controllers: [],
})
export class AdminModule {}
