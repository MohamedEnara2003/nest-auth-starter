import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AppLogger } from '@common/logger/logger.service.js';
import type { EnvConfig } from '@config/env.schema.js';
import type { PruneAuditLogsResult } from '../interfaces/auth-audit.interface.js';
import { AuthAuditLogRepository } from '../repositories/auth-audit-log.repository.js';

const MS_PER_DAY = 86_400_000;

@Injectable()
export class AuthAuditMaintenanceService {
  constructor(
    private readonly repo: AuthAuditLogRepository,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly logger: AppLogger,
  ) {}

  async pruneExpiredLogs(now = new Date()): Promise<PruneAuditLogsResult> {
    const retentionDays = this.config.get('AUDIT_LOG_RETENTION_DAYS', {
      infer: true,
    });
    const criticalRetentionDays = this.config.get(
      'AUDIT_LOG_CRITICAL_RETENTION_DAYS',
      { infer: true },
    );
    const batchSize = this.config.get('AUDIT_LOG_PRUNE_BATCH_SIZE', {
      infer: true,
    });
    const maxBatches = this.config.get('AUDIT_LOG_PRUNE_MAX_BATCHES', {
      infer: true,
    });

    const nonCriticalCutoff = new Date(
      now.getTime() - retentionDays * MS_PER_DAY,
    );
    const criticalCutoff = new Date(
      now.getTime() - criticalRetentionDays * MS_PER_DAY,
    );

    let nonCriticalDeleted = 0;
    let criticalDeleted = 0;
    let batchesExecuted = 0;
    let hitMaxBatches = false;

    // Pass 1: non-critical rows older than AUDIT_LOG_RETENTION_DAYS
    while (batchesExecuted < maxBatches) {
      const deleted = await this.repo.pruneExpiredBatch({
        cutoff: nonCriticalCutoff,
        batchSize,
        criticalOnly: false,
      });
      batchesExecuted++;
      nonCriticalDeleted += deleted;
      if (deleted < batchSize) {
        break;
      }
      if (batchesExecuted >= maxBatches) {
        hitMaxBatches = true;
      }
    }

    // Pass 2: critical rows older than AUDIT_LOG_CRITICAL_RETENTION_DAYS (remaining batch budget)
    while (batchesExecuted < maxBatches) {
      const deleted = await this.repo.pruneExpiredBatch({
        cutoff: criticalCutoff,
        batchSize,
        criticalOnly: true,
      });
      batchesExecuted++;
      criticalDeleted += deleted;
      if (deleted < batchSize) {
        break;
      }
      if (batchesExecuted >= maxBatches) {
        hitMaxBatches = true;
      }
    }

    const totalDeleted = nonCriticalDeleted + criticalDeleted;
    if (hitMaxBatches) {
      this.logger.securityEvent(
        'audit.retention_backlog',
        {
          nonCriticalDeleted,
          criticalDeleted,
          totalDeleted,
          batchesExecuted,
          maxBatches,
        },
        'warn',
      );
    }

    return {
      nonCriticalDeleted,
      criticalDeleted,
      totalDeleted,
      batchesExecuted,
      hitMaxBatches,
    };
  }

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async scheduledPruneExpiredLogs(): Promise<void> {
    try {
      await this.pruneExpiredLogs();
    } catch (error) {
      this.logger.error(
        'Audit log retention pruning failed',
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
