import type { ConfigService } from '@nestjs/config';
import type { AppLogger } from '@common/logger/logger.service.js';
import type { EnvConfig } from '@config/env.schema.js';
import type { AuthAuditLogRepository } from '../repositories/auth-audit-log.repository.js';
import { AuthAuditMaintenanceService } from './auth-audit-maintenance.service.js';

describe('AuthAuditMaintenanceService', () => {
  const createService = (overrides?: Partial<Record<keyof EnvConfig, unknown>>) => {
    const repo = {
      pruneExpiredBatch: vi.fn(),
    } as unknown as AuthAuditLogRepository;
    const config = {
      get: vi.fn((key: keyof EnvConfig) => {
        const defaults: Record<string, unknown> = {
          AUDIT_LOG_RETENTION_DAYS: 90,
          AUDIT_LOG_CRITICAL_RETENTION_DAYS: 365,
          AUDIT_LOG_PRUNE_BATCH_SIZE: 100,
          AUDIT_LOG_PRUNE_MAX_BATCHES: 3,
          ...overrides,
        };
        return defaults[key];
      }),
    } as unknown as ConfigService<EnvConfig, true>;
    const logger = {
      securityEvent: vi.fn(),
      error: vi.fn(),
    } as unknown as AppLogger;

    return {
      service: new AuthAuditMaintenanceService(repo, config, logger),
      repo,
      logger,
    };
  };

  it('prunes non-critical rows at retention cutoff then critical rows at critical retention cutoff', async () => {
    const { service, repo, logger } = createService({
      AUDIT_LOG_PRUNE_BATCH_SIZE: 100,
      AUDIT_LOG_PRUNE_MAX_BATCHES: 5,
    });
    const now = new Date('2026-11-23T04:00:00.000Z');

    vi.spyOn(repo, 'pruneExpiredBatch')
      .mockResolvedValueOnce(100)
      .mockResolvedValueOnce(25)
      .mockResolvedValueOnce(10);

    const result = await service.pruneExpiredLogs(now);

    expect(result).toEqual({
      nonCriticalDeleted: 125,
      criticalDeleted: 10,
      totalDeleted: 135,
      batchesExecuted: 3,
      hitMaxBatches: false,
    });
    expect(repo.pruneExpiredBatch).toHaveBeenNthCalledWith(1, {
      cutoff: new Date(now.getTime() - 90 * 86_400_000),
      batchSize: 100,
      criticalOnly: false,
    });
    expect(repo.pruneExpiredBatch).toHaveBeenNthCalledWith(3, {
      cutoff: new Date(now.getTime() - 365 * 86_400_000),
      batchSize: 100,
      criticalOnly: true,
    });
    expect(logger.securityEvent).not.toHaveBeenCalled();
  });

  it('stops at shared maxBatches budget and logs audit.retention_backlog warning', async () => {
    const { service, repo, logger } = createService({
      AUDIT_LOG_PRUNE_BATCH_SIZE: 50,
      AUDIT_LOG_PRUNE_MAX_BATCHES: 2,
    });

    vi.spyOn(repo, 'pruneExpiredBatch').mockResolvedValue(50);

    const result = await service.pruneExpiredLogs(
      new Date('2026-11-23T04:00:00.000Z'),
    );

    expect(result).toEqual({
      nonCriticalDeleted: 100,
      criticalDeleted: 0,
      totalDeleted: 100,
      batchesExecuted: 2,
      hitMaxBatches: true,
    });
    expect(logger.securityEvent).toHaveBeenCalledWith(
      'audit.retention_backlog',
      expect.objectContaining({
        nonCriticalDeleted: 100,
        criticalDeleted: 0,
        batchesExecuted: 2,
        maxBatches: 2,
      }),
      'warn',
    );
  });

  it('catches and logs errors in scheduledPruneExpiredLogs', async () => {
    const { service, repo, logger } = createService();
    vi.spyOn(repo, 'pruneExpiredBatch').mockRejectedValueOnce(
      new Error('db unavailable'),
    );

    await expect(service.scheduledPruneExpiredLogs()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      'Audit log retention pruning failed',
      expect.any(String),
    );
  });
});
