import type { ConfigService } from '@nestjs/config';
import type { DataSource, EntityManager, Repository } from 'typeorm';
import type { EnvConfig } from '@config/env.schema.js';
import {
  AUDIT_ADMIN_DELETE_SESSION_FLAG,
  AUDIT_PRUNE_SESSION_FLAG,
} from '../constants/audit.constants.js';
import { AuthAuditLogEntity } from '../entities/auth-audit-log.entity.js';
import { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '../enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '../enums/auth-audit-severity.enum.js';
import { AuthAuditLogRepository } from './auth-audit-log.repository.js';

describe('AuthAuditLogRepository', () => {
  const createRepo = () => {
    const queryMock = vi.fn();
    const deleteMock = vi.fn();
    const findMock = vi.fn();
    const findOneMock = vi.fn();
    const insertMock = vi.fn();
    const createMock = vi.fn((data: unknown) => data as AuthAuditLogEntity);

    const txRepo = {
      find: findMock,
      delete: deleteMock,
      create: createMock,
      insert: insertMock,
    } as unknown as Repository<AuthAuditLogEntity>;

    const txEm = {
      query: queryMock,
      getRepository: vi.fn(() => txRepo),
    } as unknown as EntityManager;

    const dataSource = {
      transaction: vi.fn(
        async <T>(work: (em: EntityManager) => Promise<T>): Promise<T> =>
          work(txEm),
      ),
    } as unknown as DataSource;

    const baseRepo = {
      create: createMock,
      insert: insertMock,
      findOne: findOneMock,
    } as unknown as Repository<AuthAuditLogEntity>;

    const config = {
      get: vi.fn((key: keyof EnvConfig) =>
        key === 'AUDIT_QUERY_TIMEOUT_MS' ? 4000 : undefined,
      ),
    } as unknown as ConfigService<EnvConfig, true>;

    return {
      repository: new AuthAuditLogRepository(baseRepo, dataSource, config),
      txEm,
      txRepo,
      baseRepo,
      queryMock,
      deleteMock,
      findMock,
      findOneMock,
      insertMock,
    };
  };

  it('appends via supplied EntityManager or default repository', async () => {
    const { repository, txEm, insertMock } = createRepo();
    const payload = {
      eventType: AuthAuditEventType.LOGOUT,
      outcome: AuthAuditOutcome.SUCCESS,
      severity: AuthAuditSeverity.INFO,
      userId: null,
      actorId: null,
      sessionId: null,
      requestId: null,
      ipAddress: null,
      userAgent: null,
      deviceId: null,
      identifierHash: null,
      pepperVersion: null,
      failureReason: null,
      metadata: {},
    };

    await repository.append(payload);
    await repository.append(payload, txEm);

    expect(insertMock).toHaveBeenCalledTimes(2);
  });

  it('findAll sets statement_timeout and orders newest first', async () => {
    const { repository, queryMock, findMock } = createRepo();
    findMock.mockResolvedValueOnce([]);

    await repository.findAll();

    expect(queryMock).toHaveBeenCalledWith(
      `SELECT set_config('statement_timeout', $1, true)`,
      ['4000'],
    );
    expect(findMock).toHaveBeenCalledWith({
      order: { createdAt: 'DESC', id: 'DESC' },
    });
  });

  it('deleteById sets app.audit_admin_delete session flag and returns boolean', async () => {
    const { repository, queryMock, deleteMock } = createRepo();
    deleteMock.mockResolvedValueOnce({ affected: 1 });

    await expect(repository.deleteById('id-1')).resolves.toBe(true);
    expect(queryMock).toHaveBeenCalledWith(
      `SELECT set_config($1, 'on', true)`,
      [AUDIT_ADMIN_DELETE_SESSION_FLAG],
    );

    deleteMock.mockResolvedValueOnce({ affected: 0 });
    await expect(repository.deleteById('missing')).resolves.toBe(false);
  });

  it('pruneExpiredBatch sets app.audit_retention_prune flag and filters by severity pass', async () => {
    const { repository, queryMock } = createRepo();
    const cutoff = new Date('2026-01-01T00:00:00.000Z');

    queryMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([{ deletedCount: 2 }]);

    const nonCrit = await repository.pruneExpiredBatch({
      cutoff,
      batchSize: 500,
      criticalOnly: false,
    });
    expect(nonCrit).toBe(2);
    expect(queryMock).toHaveBeenNthCalledWith(
      1,
      `SELECT set_config($1, 'on', true)`,
      [AUDIT_PRUNE_SESSION_FLAG],
    );
    expect(String(queryMock.mock.calls[1]?.[0])).toContain(
      `"severity" <> 'critical'`,
    );

    queryMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([{ deletedCount: 1 }]);
    const crit = await repository.pruneExpiredBatch({
      cutoff,
      batchSize: 500,
      criticalOnly: true,
    });
    expect(crit).toBe(1);
    expect(String(queryMock.mock.calls[3]?.[0])).toContain(
      `"severity" = 'critical'`,
    );
  });
});
