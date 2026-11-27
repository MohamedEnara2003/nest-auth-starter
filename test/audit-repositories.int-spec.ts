import type { ConfigService } from '@nestjs/config';
import { DataSource, QueryFailedError } from 'typeorm';
import { AppLogger } from '@common/logger/logger.service.js';
import type { EnvConfig } from '@config/env.schema.js';
import { getDataSourceOptions } from '@infrastructure/database/data-source.js';
import { AUDIT_METADATA_MAX_BYTES } from '@modules/iam/auth-audit/constants/audit.constants.js';
import { AuthAuditLogEntity } from '@modules/iam/auth-audit/entities/auth-audit-log.entity.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';
import type { AppendAuthAuditLogInput } from '@modules/iam/auth-audit/interfaces/auth-audit.interface.js';
import { AuthAuditLogRepository } from '@modules/iam/auth-audit/repositories/auth-audit-log.repository.js';
import { AuditMetadataSanitizer } from '@modules/iam/auth-audit/services/audit-metadata-sanitizer.service.js';
import { AuthAuditMaintenanceService } from '@modules/iam/auth-audit/services/auth-audit-maintenance.service.js';
import { resetAuditLogs } from './helpers/reset-audit-logs.js';

function pgErrorCode(error: unknown): string | undefined {
  if (!(error instanceof QueryFailedError)) return undefined;
  return (error.driverError as { code?: string }).code;
}

function baseRow(
  overrides: Partial<AppendAuthAuditLogInput> = {},
): AppendAuthAuditLogInput {
  return {
    eventType: AuthAuditEventType.LOGIN_SUCCESS,
    outcome: AuthAuditOutcome.SUCCESS,
    severity: AuthAuditSeverity.INFO,
    userId: '11111111-1111-4111-8111-111111111111',
    actorId: null,
    sessionId: '22222222-2222-4222-8222-222222222222',
    requestId: '33333333-3333-4333-8333-333333333333',
    ipAddress: '203.0.113.42',
    userAgent: 'Vitest/1.0',
    deviceId: 'device_1234',
    identifierHash: null,
    pepperVersion: null,
    failureReason: null,
    metadata: { method: 'password', evictedSessionCount: 0 },
    ...overrides,
  };
}

describe('AuthAuditLogRepository (PostgreSQL integration, migration-backed)', () => {
  let dataSource: DataSource;
  let repo: AuthAuditLogRepository;
  let config: ConfigService<EnvConfig, true>;

  beforeAll(async () => {
    dataSource = new DataSource({
      ...getDataSourceOptions(process.env.DB_URL),
      entities: [AuthAuditLogEntity],
      dropSchema: true,
    });
    await dataSource.initialize();
    await dataSource.runMigrations();

    config = {
      get: vi.fn((key: keyof EnvConfig) => {
        const values: Record<string, unknown> = {
          AUDIT_QUERY_TIMEOUT_MS: 5000,
          AUDIT_LOG_RETENTION_DAYS: 90,
          AUDIT_LOG_CRITICAL_RETENTION_DAYS: 365,
          AUDIT_LOG_PRUNE_BATCH_SIZE: 2,
          AUDIT_LOG_PRUNE_MAX_BATCHES: 50,
        };
        return values[key];
      }),
    } as unknown as ConfigService<EnvConfig, true>;

    repo = new AuthAuditLogRepository(
      dataSource.getRepository(AuthAuditLogEntity),
      dataSource,
      config,
    );
  }, 30_000);

  afterEach(async () => {
    await resetAuditLogs(dataSource);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await resetAuditLogs(dataSource);
      await dataSource.destroy();
    }
  });

  it('appends, queries (findAll/findById), and enforces PostgreSQL CHECK constraints and inet validation', async () => {
    const inserted = await repo.append(
      baseRow({
        identifierHash: Buffer.alloc(32, 0x11),
        pepperVersion: 1,
      }),
    );

    expect(inserted.id).toBeTruthy();
    expect(inserted.createdAt).toBeInstanceOf(Date);

    const fetched = await repo.findById(inserted.id);
    expect(fetched?.id).toBe(inserted.id);
    expect(fetched?.ipAddress).toBe('203.0.113.42');

    const all = await repo.findAll();
    expect(all.map((r) => r.id)).toEqual([inserted.id]);

    // Invalid outcome
    await expect(
      dataSource.query(
        `INSERT INTO "auth_audit_logs" ("event_type", "outcome", "severity") VALUES ('login_success', 'bogus', 'info')`,
      ),
    ).rejects.toThrow();

    // Invalid severity
    await expect(
      dataSource.query(
        `INSERT INTO "auth_audit_logs" ("event_type", "outcome", "severity") VALUES ('login_success', 'success', 'bogus')`,
      ),
    ).rejects.toThrow();

    // Empty / oversized event_type
    await expect(
      dataSource.query(
        `INSERT INTO "auth_audit_logs" ("event_type", "outcome") VALUES ('', 'success')`,
      ),
    ).rejects.toThrow();
    await expect(
      dataSource.query(
        `INSERT INTO "auth_audit_logs" ("event_type", "outcome") VALUES ($1, 'success')`,
        ['e'.repeat(65)],
      ),
    ).rejects.toThrow();

    // Non-object metadata & >4096 byte metadata
    await expect(
      dataSource.query(
        `INSERT INTO "auth_audit_logs" ("event_type", "outcome", "metadata") VALUES ('logout', 'success', '[]'::jsonb)`,
      ),
    ).rejects.toThrow();
    await expect(
      dataSource.query(
        `INSERT INTO "auth_audit_logs" ("event_type", "outcome", "metadata") VALUES ('logout', 'success', $1::jsonb)`,
        [JSON.stringify({ payload: 'x'.repeat(4200) })],
      ),
    ).rejects.toThrow();

    // Unpaired identifier_hash / pepper_version
    await expect(
      dataSource.query(
        `INSERT INTO "auth_audit_logs" ("event_type", "outcome", "identifier_hash") VALUES ('login_failed', 'failure', $1)`,
        [Buffer.alloc(32, 0x22)],
      ),
    ).rejects.toThrow();

    // Invalid inet
    await expect(
      dataSource.query(
        `INSERT INTO "auth_audit_logs" ("event_type", "outcome", "ip_address") VALUES ('login_failed', 'failure', 'not-an-ip')`,
      ),
    ).rejects.toThrow();
  });

  it('enforces UPDATE, unguarded DELETE, and TRUNCATE immutability triggers while allowing deleteById and resetAuditLogs', async () => {
    const row = await repo.append(baseRow());

    try {
      await dataSource.query(
        `UPDATE "auth_audit_logs" SET "failure_reason" = 'tampered' WHERE "id" = $1`,
        [row.id],
      );
      expect.unreachable('UPDATE must be rejected by trigger');
    } catch (error) {
      expect(pgErrorCode(error)).toBe('23001');
    }

    try {
      await dataSource.query(`DELETE FROM "auth_audit_logs" WHERE "id" = $1`, [
        row.id,
      ]);
      expect.unreachable('Unguarded DELETE must be rejected by trigger');
    } catch (error) {
      expect(pgErrorCode(error)).toBe('23001');
    }

    try {
      await dataSource.query(`TRUNCATE TABLE "auth_audit_logs"`);
      expect.unreachable('TRUNCATE must be rejected by trigger');
    } catch (error) {
      expect(pgErrorCode(error)).toBe('23001');
    }

    // Admin single-row deleteById succeeds via app.audit_admin_delete = 'on'
    await expect(repo.deleteById(row.id)).resolves.toBe(true);
    await expect(repo.findById(row.id)).resolves.toBeNull();
    await expect(repo.deleteById(row.id)).resolves.toBe(false);

    // resetAuditLogs cleans via app.audit_retention_prune = 'on'
    await repo.append(baseRow());
    await resetAuditLogs(dataSource);
    await expect(repo.findAll()).resolves.toEqual([]);
  });

  it('inserts dense metadata right at the 3072-byte sanitizer cap cleanly under PostgreSQL 4096-byte CHECK', async () => {
    const sanitizer = new AuditMetadataSanitizer(new AppLogger());

    // Build dense key/value pairs where jsonb::text expands with extra spaces after ":" and ","
    const dense: Record<string, string> = {};
    let idx = 0;
    while (true) {
      const candidate = { ...dense, [`k${idx}`]: 'v' };
      if (
        Buffer.byteLength(JSON.stringify(candidate), 'utf8') >
        AUDIT_METADATA_MAX_BYTES
      ) {
        break;
      }
      dense[`k${idx}`] = 'v';
      idx++;
    }

    const sanitizedAtBoundary = sanitizer.sanitize(
      dense,
      AuthAuditEventType.LOGIN_SUCCESS,
    );
    expect(sanitizedAtBoundary).not.toEqual({ truncated: true });
    expect(
      Buffer.byteLength(JSON.stringify(sanitizedAtBoundary), 'utf8'),
    ).toBeLessThanOrEqual(AUDIT_METADATA_MAX_BYTES);

    const inserted = await repo.append(
      baseRow({ metadata: sanitizedAtBoundary }),
    );
    expect(inserted.id).toBeTruthy();

    // Above 3072 bytes truncates to { truncated: true } and inserts cleanly
    const overSanitized = sanitizer.sanitize(
      { blob: 'z'.repeat(AUDIT_METADATA_MAX_BYTES + 10) },
      AuthAuditEventType.LOGIN_SUCCESS,
    );
    expect(overSanitized).toEqual({ truncated: true });
    const truncatedRow = await repo.append(baseRow({ metadata: overSanitized }));
    expect(truncatedRow.metadata).toEqual({ truncated: true });
  });

  it('prunes non-critical (>90d) and critical (>365d) rows concurrently via FOR UPDATE SKIP LOCKED without conflicts', async () => {
    const now = new Date('2026-11-23T04:00:00.000Z');
    const daysAgo = (days: number) =>
      new Date(now.getTime() - days * 86_400_000);

    const insertAt = async (
      severity: AuthAuditSeverity,
      createdAt: Date,
    ): Promise<string> => {
      const [row] = (await dataSource.query(
        `INSERT INTO "auth_audit_logs" ("event_type", "outcome", "severity", "created_at")
         VALUES ($1, $2, $3, $4)
         RETURNING "id"`,
        [
          severity === AuthAuditSeverity.CRITICAL
            ? AuthAuditEventType.REFRESH_TOKEN_REUSED
            : AuthAuditEventType.LOGIN_SUCCESS,
          AuthAuditOutcome.SUCCESS,
          severity,
          createdAt,
        ],
      )) as Array<{ id: string }>;
      return row.id;
    };

    // Expired non-critical (>90d): 4 rows
    for (let i = 0; i < 4; i++) {
      await insertAt(AuthAuditSeverity.INFO, daysAgo(100 + i));
    }
    // Recent non-critical (<90d): 1 row (MUST remain)
    const keptInfoId = await insertAt(AuthAuditSeverity.INFO, daysAgo(30));

    // Mid-age critical (200d — older than 90d, younger than 365d: MUST remain!)
    const keptCriticalId = await insertAt(
      AuthAuditSeverity.CRITICAL,
      daysAgo(200),
    );

    // Expired critical (>365d): 3 rows
    for (let i = 0; i < 3; i++) {
      await insertAt(AuthAuditSeverity.CRITICAL, daysAgo(400 + i));
    }

    const maintenanceA = new AuthAuditMaintenanceService(
      repo,
      config,
      new AppLogger(),
    );
    const maintenanceB = new AuthAuditMaintenanceService(
      repo,
      config,
      new AppLogger(),
    );

    const [resA, resB] = await Promise.all([
      maintenanceA.pruneExpiredLogs(now),
      maintenanceB.pruneExpiredLogs(now),
    ]);

    expect(resA.nonCriticalDeleted + resB.nonCriticalDeleted).toBe(4);
    expect(resA.criticalDeleted + resB.criticalDeleted).toBe(3);

    const remaining = await repo.findAll();
    expect(new Set(remaining.map((r) => r.id))).toEqual(
      new Set([keptInfoId, keptCriticalId]),
    );
  });
});
