import { DataSource } from 'typeorm';
import type { QueryRunner } from 'typeorm';
import { AppLogger } from '../src/common/logger/logger.service.js';
import type { MailProducer } from '../src/infrastructure/mail/mail.producer.js';
import { getDataSourceOptions } from '../src/infrastructure/database/data-source.js';
import { InitialAuthSchema1769999999999 } from '../src/infrastructure/database/migrations/1769999999999-InitialAuthSchema.js';
import { AddSessionRefreshRotationFields1770000000000 } from '../src/infrastructure/database/migrations/1770000000000-AddSessionRefreshRotationFields.js';
import { DropUnusedAuthColumns1770000000001 } from '../src/infrastructure/database/migrations/1770000000001-DropUnusedAuthColumns.js';
import { AddEmailChangedSessionRevokeReason1770000000002 } from '../src/infrastructure/database/migrations/1770000000002-AddEmailChangedSessionRevokeReason.js';
import { AddTotpAndRecoveryCodes1770000000003 } from '../src/infrastructure/database/migrations/1770000000003-AddTotpAndRecoveryCodes.js';
import { ResetLegacyEmailOtpTwoFactor1770000000004 } from '../src/infrastructure/database/migrations/1770000000004-ResetLegacyEmailOtpTwoFactor.js';
import { AddOAuthUnlinkedSessionRevokeReason1770000000005 } from '../src/infrastructure/database/migrations/1770000000005-AddOAuthUnlinkedSessionRevokeReason.js';
import { AddAuthAuditLogs1770000000006 } from '../src/infrastructure/database/migrations/1770000000006-AddAuthAuditLogs.js';
import { AddRoleChangedSessionRevokeReason1770000000007 } from '../src/infrastructure/database/migrations/1770000000007-AddRoleChangedSessionRevokeReason.js';
import { AddPhase3PerformanceIndexes1770000000008 } from '../src/infrastructure/database/migrations/1770000000008-AddPhase3PerformanceIndexes.js';
import { LegacyTwoFactorResetNotifier } from '../src/modules/iam/users/services/legacy-two-factor-reset-notifier.service.js';

describe('database migrations', () => {
  it('builds the entity schema from all migrations without production synchronization', async () => {
    const dataSource = new DataSource({
      ...getDataSourceOptions(process.env.DB_URL),
      dropSchema: true,
    });

    await dataSource.initialize();
    try {
      const expectedMigrations = dataSource.migrations
        .map(({ name }) => name ?? '')
        .sort((left, right) => left.localeCompare(right));
      const appliedMigrations = await dataSource.runMigrations();
      expect(
        appliedMigrations
          .map(({ name }) => name ?? '')
          .sort((left, right) => left.localeCompare(right)),
      ).toEqual(expectedMigrations);
      expect(await dataSource.showMigrations()).toBe(false);

      const schemaDiff = await dataSource.driver.createSchemaBuilder().log();
      expect(schemaDiff.upQueries).toEqual([]);

      const sessionColumns = (await dataSource.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'user_sessions'`,
      )) as Array<{ column_name: string }>;
      const actualSessionColumns = new Set(
        sessionColumns.map(({ column_name }) => column_name),
      );
      const expectedSessionColumns = dataSource
        .getMetadata('UserSessionEntity')
        .columns.map(({ databaseName }) => databaseName);

      expect(actualSessionColumns).toEqual(new Set(expectedSessionColumns));
      expect(actualSessionColumns.has('previous_pepper_version')).toBe(true);
      expect(actualSessionColumns.has('refresh_token_locator')).toBe(true);
      const userColumns = (await dataSource.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'users'`,
      )) as Array<{ column_name: string }>;
      expect(
        userColumns.some(({ column_name }) => column_name === 'token_version'),
      ).toBe(false);
      expect(
        userColumns.some(({ column_name }) => column_name === 'two_factor_enabled'),
      ).toBe(true);
      const credentialColumns = (await dataSource.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'user_credentials'`,
      )) as Array<{ column_name: string }>;
      const actualCredentialColumns = new Set(
        credentialColumns.map(({ column_name }) => column_name),
      );
      expect(actualCredentialColumns.has('failed_attempts')).toBe(false);
      expect(actualCredentialColumns.has('last_failed_at')).toBe(false);
      expect(actualCredentialColumns.has('locked_until')).toBe(false);

      for (const [tableName, entityName] of [
        ['user_totp_credentials', 'UserTotpCredentialEntity'],
        ['user_recovery_codes', 'UserRecoveryCodeEntity'],
        ['auth_audit_logs', 'AuthAuditLogEntity'],
      ] as const) {
        const columns = (await dataSource.query(
          `SELECT column_name
           FROM information_schema.columns
           WHERE table_schema = current_schema() AND table_name = $1`,
          [tableName],
        )) as Array<{ column_name: string }>;
        const actual = new Set(columns.map(({ column_name }) => column_name));
        const expected = dataSource
          .getMetadata(entityName)
          .columns.map(({ databaseName }) => databaseName);
        expect(actual).toEqual(new Set(expected));
      }

      expect(getDataSourceOptions(process.env.DB_URL).synchronize).toBe(false);

      // Verify 1770000000006 installed both immutability triggers
      const activeTriggers = (await dataSource.query(
        `SELECT tgname
         FROM pg_trigger
         WHERE tgrelid = '"auth_audit_logs"'::regclass AND NOT tgisinternal`,
      )) as Array<{ tgname: string }>;
      expect(new Set(activeTriggers.map((t) => t.tgname))).toEqual(
        new Set([
          'auth_audit_logs_immutable_trg',
          'auth_audit_logs_no_truncate_trg',
        ]),
      );

      // Verify 1770000000007 added role_changed to user_sessions_reason_valid, then undo cleanly
      const latestConstraint = (await dataSource.query(
        `SELECT pg_get_constraintdef(oid) AS def
         FROM pg_constraint
         WHERE conname = 'user_sessions_reason_valid'
           AND conrelid = '"user_sessions"'::regclass`,
      )) as Array<{ def: string }>;
      expect(latestConstraint[0]?.def).toContain('oauth_unlinked');
      expect(latestConstraint[0]?.def).toContain('role_changed');

      await dataSource.undoLastMigration();
      const performanceIndexesAfterUndo = (await dataSource.query(
        `SELECT indexname FROM pg_indexes
         WHERE schemaname = 'public'
           AND indexname IN ('users_created_at_id_idx', 'user_sessions_revoked_at_idx')`,
      )) as Array<{ indexname: string }>;
      expect(performanceIndexesAfterUndo).toEqual([]);

      await dataSource.undoLastMigration();
      const afterRoleUndoConstraint = (await dataSource.query(
        `SELECT pg_get_constraintdef(oid) AS def
         FROM pg_constraint
         WHERE conname = 'user_sessions_reason_valid'
           AND conrelid = '"user_sessions"'::regclass`,
      )) as Array<{ def: string }>;
      expect(afterRoleUndoConstraint[0]?.def).toContain('oauth_unlinked');
      expect(afterRoleUndoConstraint[0]?.def).not.toContain('role_changed');

      // Undo 1770000000006 cleanly and verify table + trigger function are dropped
      await dataSource.undoLastMigration();
      const auditTableAfterUndo = (await dataSource.query(
        `SELECT to_regclass('public.auth_audit_logs') AS table_name`,
      )) as Array<{ table_name: string | null }>;
      expect(auditTableAfterUndo[0]?.table_name).toBeNull();
      const auditFnAfterUndo = (await dataSource.query(
        `SELECT proname FROM pg_proc WHERE proname = 'prevent_auth_audit_log_mutation'`,
      )) as Array<{ proname: string }>;
      expect(auditFnAfterUndo).toEqual([]);

      // Verify 1770000000005 accepts both two_factor_disabled and oauth_unlinked
      const activeConstraint = (await dataSource.query(
        `SELECT pg_get_constraintdef(oid) AS def
         FROM pg_constraint
         WHERE conname = 'user_sessions_reason_valid'
           AND conrelid = '"user_sessions"'::regclass`,
      )) as Array<{ def: string }>;
      expect(activeConstraint[0]?.def).toContain('two_factor_disabled');
      expect(activeConstraint[0]?.def).toContain('oauth_unlinked');

      // Undo 1770000000005 cleanly and verify exact 1770000000003 check constraint restoration
      await dataSource.undoLastMigration();
      const revertedConstraint = (await dataSource.query(
        `SELECT pg_get_constraintdef(oid) AS def
         FROM pg_constraint
         WHERE conname = 'user_sessions_reason_valid'
           AND conrelid = '"user_sessions"'::regclass`,
      )) as Array<{ def: string }>;
      expect(revertedConstraint[0]?.def).toContain('two_factor_disabled');
      expect(revertedConstraint[0]?.def).not.toContain('oauth_unlinked');

      // ResetLegacyEmailOtpTwoFactor (1770000000004) is intentionally irreversible
      await expect(dataSource.undoLastMigration()).rejects.toThrow(
        /irreversible/i,
      );

      // Re-apply 1770000000005, 1770000000006, 1770000000007, and 1770000000008
      const reapplied = await dataSource.runMigrations();
      expect(reapplied.map(({ name }) => name)).toEqual([
        new AddOAuthUnlinkedSessionRevokeReason1770000000005().name,
        new AddAuthAuditLogs1770000000006().name,
        new AddRoleChangedSessionRevokeReason1770000000007().name,
        new AddPhase3PerformanceIndexes1770000000008().name,
      ]);
      const reappliedTriggers = (await dataSource.query(
        `SELECT tgname
         FROM pg_trigger
         WHERE tgrelid = '"auth_audit_logs"'::regclass AND NOT tgisinternal`,
      )) as Array<{ tgname: string }>;
      expect(new Set(reappliedTriggers.map((t) => t.tgname))).toEqual(
        new Set([
          'auth_audit_logs_immutable_trg',
          'auth_audit_logs_no_truncate_trg',
        ]),
      );
      const postRoundTripDiff = await dataSource.driver
        .createSchemaBuilder()
        .log();
      expect(postRoundTripDiff.upQueries).toEqual([]);
    } finally {
      await dataSource.destroy();
    }
  });

  it('supports AddTotpAndRecoveryCodes down() round-trip and re-apply parity', async () => {
    const dataSource = new DataSource({
      ...getDataSourceOptions(process.env.DB_URL),
      migrations: [
        InitialAuthSchema1769999999999,
        AddSessionRefreshRotationFields1770000000000,
        DropUnusedAuthColumns1770000000001,
        AddEmailChangedSessionRevokeReason1770000000002,
        AddTotpAndRecoveryCodes1770000000003,
      ],
      dropSchema: true,
    });

    await dataSource.initialize();
    try {
      await dataSource.runMigrations();
      await dataSource.undoLastMigration();

      const queryRunner = dataSource.createQueryRunner();
      try {
        expect(await queryRunner.hasTable('user_totp_credentials')).toBe(false);
        expect(await queryRunner.hasTable('user_recovery_codes')).toBe(false);
        const constraint = (await queryRunner.query(
          `SELECT pg_get_constraintdef(oid) AS def
           FROM pg_constraint
           WHERE conname = 'user_sessions_reason_valid'
             AND conrelid = '"user_sessions"'::regclass`,
        )) as Array<{ def: string }>;
        expect(constraint[0]?.def).toContain('email_changed');
        expect(constraint[0]?.def).not.toContain('two_factor_disabled');
      } finally {
        await queryRunner.release();
      }

      const reapplied = await dataSource.runMigrations();
      expect(reapplied.map(({ name }) => name)).toEqual([
        'AddTotpAndRecoveryCodes1770000000003',
      ]);
      const postRoundTripDiff = await dataSource.driver
        .createSchemaBuilder()
        .log();
      expect(
        postRoundTripDiff.upQueries.filter(
          ({ query }) =>
            !query.includes('"auth_audit_logs"') &&
            !query.includes('users_created_at_id_idx') &&
            !query.includes('user_sessions_revoked_at_idx') &&
            !query.includes('user_sessions_absolute_expires_at_idx'),
        ),
      ).toEqual([]);
    } finally {
      await dataSource.destroy();
    }
  });

  it('resets legacy Email-OTP 2FA users atomically, leaves TOTP users intact, and drains notices once via SKIP LOCKED', async () => {
    const dataSource = new DataSource({
      ...getDataSourceOptions(process.env.DB_URL),
      migrations: [
        InitialAuthSchema1769999999999,
        AddSessionRefreshRotationFields1770000000000,
        DropUnusedAuthColumns1770000000001,
        AddEmailChangedSessionRevokeReason1770000000002,
        AddTotpAndRecoveryCodes1770000000003,
      ],
      dropSchema: true,
    });

    await dataSource.initialize();
    try {
      await dataSource.runMigrations();

      const [legacyEn] = (await dataSource.query(
        `INSERT INTO "users" ("email", "locale", "two_factor_enabled", "status")
         VALUES ('legacy-en@example.test', 'en', true, 'active')
         RETURNING "id"`,
      )) as Array<{ id: string }>;
      const [legacyAr] = (await dataSource.query(
        `INSERT INTO "users" ("email", "locale", "two_factor_enabled", "status")
         VALUES ('legacy-ar@example.test', 'ar', true, 'active')
         RETURNING "id"`,
      )) as Array<{ id: string }>;
      const [legacyDeleted] = (await dataSource.query(
        `INSERT INTO "users" ("email", "locale", "two_factor_enabled", "status", "deleted_at")
         VALUES ('legacy-del@example.test', 'en', true, 'deleted', now())
         RETURNING "id"`,
      )) as Array<{ id: string }>;
      const [totpUser] = (await dataSource.query(
        `INSERT INTO "users" ("email", "locale", "two_factor_enabled", "status")
         VALUES ('totp-active@example.test', 'en', true, 'active')
         RETURNING "id"`,
      )) as Array<{ id: string }>;
      await dataSource.query(
        `INSERT INTO "user_totp_credentials" ("user_id", "encrypted_secret", "key_version")
         VALUES ($1, $2, 1)`,
        [totpUser.id, Buffer.alloc(44, 5)],
      );

      const queryRunner = dataSource.createQueryRunner();
      try {
        const resetMigration = new ResetLegacyEmailOtpTwoFactor1770000000004();
        await resetMigration.up(queryRunner);
        // Re-running is idempotent via ON CONFLICT DO NOTHING
        await resetMigration.up(queryRunner);
        await expect(resetMigration.down()).rejects.toThrow(/irreversible/i);
      } finally {
        await queryRunner.release();
      }

      const flags = (await dataSource.query(
        `SELECT "id", "two_factor_enabled" AS "twoFactorEnabled" FROM "users"`,
      )) as Array<{ id: string; twoFactorEnabled: boolean }>;
      const flagById = new Map(flags.map((r) => [r.id, r.twoFactorEnabled]));
      expect(flagById.get(legacyEn.id)).toBe(false);
      expect(flagById.get(legacyAr.id)).toBe(false);
      expect(flagById.get(legacyDeleted.id)).toBe(false);
      expect(flagById.get(totpUser.id)).toBe(true);

      const notices = (await dataSource.query(
        `SELECT "user_id" AS "userId", "notified_at" AS "notifiedAt"
         FROM "two_factor_legacy_reset_notices"`,
      )) as Array<{ userId: string; notifiedAt: Date | null }>;
      expect(new Set(notices.map((n) => n.userId))).toEqual(
        new Set([legacyEn.id, legacyAr.id, legacyDeleted.id]),
      );

      // Drain concurrently with two notifiers (batchSize=1) to verify SKIP LOCKED + jobId
      const enqueued: Array<Record<string, unknown>> = [];
      const mockMailProducer = {
        enqueueTwoFactorNotice: vi.fn(async (params: Record<string, unknown>) => {
          enqueued.push(params);
        }),
      } as unknown as MailProducer;
      const notifierA = new LegacyTwoFactorResetNotifier(
        dataSource,
        mockMailProducer,
        new AppLogger(),
      );
      const notifierB = new LegacyTwoFactorResetNotifier(
        dataSource,
        mockMailProducer,
        new AppLogger(),
      );

      await Promise.all([notifierA.drainNotices(1), notifierB.drainNotices(1)]);

      expect(enqueued).toHaveLength(2);
      expect(enqueued).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            email: 'legacy-en@example.test',
            variant: 'legacy_reset',
            lang: 'en',
            jobId: `legacy-reset:${legacyEn.id}`,
          }),
          expect.objectContaining({
            email: 'legacy-ar@example.test',
            variant: 'legacy_reset',
            lang: 'ar',
            jobId: `legacy-reset:${legacyAr.id}`,
          }),
        ]),
      );

      const remaining = (await dataSource.query(
        `SELECT count(*)::int AS count FROM "two_factor_legacy_reset_notices" WHERE "notified_at" IS NULL`,
      )) as Array<{ count: number }>;
      expect(remaining[0].count).toBe(0);

      // Second drain is a no-op
      await expect(notifierA.drainNotices()).resolves.toBe(0);
      expect(mockMailProducer.enqueueTwoFactorNotice).toHaveBeenCalledTimes(2);
    } finally {
      await dataSource.destroy();
    }
  });

  it('is idempotent for databases previously created with synchronize', async () => {
    const dataSource = new DataSource({
      ...getDataSourceOptions(process.env.DB_URL),
      dropSchema: true,
    });

    await dataSource.initialize();
    try {
      // Reproduce an older environment where the entities were created by
      // synchronize before any migration ran.
      await dataSource.synchronize();
      const before = await dataSource.query(
        `SELECT count(*)::int AS count FROM information_schema.tables
         WHERE table_schema = current_schema()`,
      );
      expect((before as Array<{ count: number }>)[0].count).toBeGreaterThan(0);

      const expectedBaselineTables = [
        'users',
        'password_reset_tokens',
        'user_credentials',
        'user_oauth_accounts',
        'user_sessions',
      ];
      const queryRunner = dataSource.createQueryRunner();
      try {
        for (const table of expectedBaselineTables) {
          expect(await queryRunner.hasTable(table)).toBe(true);
        }
      } finally {
        await queryRunner.release();
      }

      const applied = await dataSource.runMigrations();
      expect(applied.length).toBe(dataSource.migrations.length);
      expect(await dataSource.showMigrations()).toBe(false);

      const rerun = await dataSource.runMigrations();
      expect(rerun).toEqual([]);

      const schemaDiff = await dataSource.driver.createSchemaBuilder().log();
      expect(schemaDiff.upQueries).toEqual([]);
    } finally {
      await dataSource.destroy();
    }
  });

  it('rejects a partial baseline schema with the missing tables identified', async () => {
    const migration = new InitialAuthSchema1769999999999();
    const existingTables = new Set(['users', 'user_sessions']);
    const query = vi.fn();
    const queryRunner = {
      hasTable: vi.fn(async (table: string) => existingTables.has(table)),
      query,
    } as unknown as QueryRunner;

    await expect(migration.up(queryRunner)).rejects.toThrow(
      'Initial auth schema is partial; found [users, user_sessions] and missing [password_reset_tokens, user_credentials, user_oauth_accounts]',
    );
    expect(query).not.toHaveBeenCalled();
  });
});
