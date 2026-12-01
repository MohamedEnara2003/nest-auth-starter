# 06: Database Architecture

## Contents
- [PostgreSQL & TypeORM configuration](#postgresql--typeorm-configuration)
- [Development, test, and production differences](#development-test-and-production-differences)
- [Entity conventions](#entity-conventions)
- [Database tables, relationships, indexes, and triggers](#database-tables-relationships-indexes-and-triggers)
- [Repository & transaction patterns](#repository--transaction-patterns)
- [Pagination & query timeouts](#pagination--query-timeouts)
- [Migration strategy & safety rules](#migration-strategy--safety-rules)

## PostgreSQL & TypeORM configuration

Configured in [data-source.ts](../../src/infrastructure/database/data-source.ts) and [database.module.ts](../../src/infrastructure/database/database.module.ts):

- **Driver:** `postgres` (`pg`), UUID generation via `pgcrypto` (`uuidExtension: 'pgcrypto'`, `installExtensions: false`).
- **Schema:** `public` (default).
- **`synchronize`:** `false` (hardcoded; never enable).
- **`migrationsRun`:** `false` (hardcoded; migrations are run explicitly via CLI or CI/deployment step).
- **Discovery:** `entities: ['dist/**/*.entity.js']`, `migrations: ['dist/infrastructure/database/migrations/*.js']`, plus `autoLoadEntities: true` in `DatabaseModule`.
- **Pool defaults:** `DB_POOL_MAX=20`, `DB_IDLE_TIMEOUT_MS=30000`, `DB_CONNECT_TIMEOUT_MS=5000`.

## Development, test, and production differences

| Environment | Database & SSL rules |
|---|---|
| Development | Local Docker Compose `postgres:16-alpine` (host port `5433` → `5432`). Plaintext connection allowed. |
| Integration / Migration tests | [test/integration/setup.ts](../../test/integration/setup.ts) creates/uses `*_integration_test` (`nest_auth_starter_integration_test` or `nest_auth_starter_migrations_integration_test`). `test/migrations.migration.int-spec.ts` runs `dropSchema: true` + `runMigrations()`. |
| Production | [env.schema.ts](../../src/config/env.schema.ts) requires `DB_URL` to use `sslmode=verify-full` unless `ALLOW_INSECURE_INTERNAL_NETWORK=true`. |

## Entity conventions

- **Base classes** ([abstract.entity.ts](../../src/infrastructure/database/data-access/abstract.entity.ts)):
  - `AbstractEntity` — `id` (`uuid` PK), `createdAt` (`timestamptz`), `updatedAt` (`timestamptz`).
  - `AbstractCreatedEntity` — `id` (`uuid` PK), `createdAt` (`timestamptz`) for append-only tables (`PasswordResetTokenEntity`, `UserRecoveryCodeEntity`, `AuthAuditLogEntity`).
- **Naming:** `snake_case` table and column names; explicit `@Entity({ name: '...' })` and `@Column({ name: '...' })`.
- **Enum `CHECK` constraints:** Use `enumCheck(column, Enum)` ([enum-check.ts](../../src/infrastructure/database/data-access/enum-check.ts)) on low-churn enums so TypeORM metadata and SQL DDL match exactly. High-churn taxonomies (e.g., `auth_audit_logs.event_type`) use length `CHECK` constraints instead of enum `CHECK`s to avoid `ACCESS EXCLUSIVE` table scans on future additions.

## Database tables, relationships, indexes, and triggers

See [diagrams/database-architecture.md](diagrams/database-architecture.md) for the ER diagram.

| Table | Entity | Key constraints, indexes & triggers |
|---|---|---|
| `users` | `UserEntity` | Unique `users_email_uq` (`email`), partial unique `users_phone_uq` (`phone IS NOT NULL`), partial `users_elevated_role_idx` (`role <> 'user'`), composite `users_created_at_id_idx` (`created_at`, `id`). (`token_version` and its `CHECK` were dropped in `…0001`). |
| `user_credentials` | `UserCredentialEntity` | FK `user_id → users(id) ON DELETE CASCADE`, unique `user_credentials_user_uq` (`user_id`), `CHECK` `user_credentials_pepper_pos` (`pepper_version >= 1`). |
| `password_reset_tokens` | `PasswordResetTokenEntity` | FK `user_id → users(id) ON DELETE CASCADE`, unique `password_reset_tokens_token_hash_uq` (`token_hash`), partial unique `password_reset_tokens_user_id_unused_uq` (`user_id WHERE used_at IS NULL`), partial `password_reset_tokens_expires_at_idx`. |
| `user_sessions` | `UserSessionEntity` | FK `user_id → users(id) ON DELETE CASCADE`, unique `user_sessions_refresh_token_hash_uq`, unique `user_sessions_refresh_token_locator_uq`, partial `user_sessions_user_active_created_idx` (`user_id, created_at WHERE revoked_at IS NULL`), `user_sessions_expires_at_idx`, `user_sessions_revoked_at_idx`, `user_sessions_absolute_expires_at_idx`, `CHECK` `user_sessions_reason_valid` (14 reasons). |
| `user_totp_credentials` | `UserTotpCredentialEntity` | FK `user_id → users(id) ON DELETE CASCADE`, unique `user_totp_credentials_user_uq`, `CHECK`s on secret length (`44..256`), `key_version >= 1`, `last_used_step >= 0`. |
| `user_recovery_codes` | `UserRecoveryCodeEntity` | FK `user_id → users(id) ON DELETE CASCADE`, unique `user_recovery_codes_user_code_uq` (`user_id, code_hash`), partial `user_recovery_codes_user_unused_idx`, `CHECK`s on hash length (`32`) and `pepper_version >= 1`. |
| `user_oauth_accounts` | `UserOAuthAccountEntity` | FK `user_id → users(id) ON DELETE CASCADE`, unique `user_oauth_accounts_provider_subject_uq`, unique `user_oauth_accounts_user_provider_uq`, `CHECK`s on provider/subject/email lengths. |
| `auth_audit_logs` | `AuthAuditLogEntity` | **No FK to `users`** (logs survive user deletion). Indexes: `auth_audit_logs_user_created_idx`, `auth_audit_logs_event_created_idx`, `auth_audit_logs_created_at_idx`, `auth_audit_logs_request_id_idx`, `auth_audit_logs_identifier_created_idx`. `CHECK`s on outcome, severity, lengths, metadata JSONB (`<= 4096` bytes). **Triggers:** `auth_audit_logs_immutable_trg` (blocks `UPDATE` and `DELETE` unless `app.audit_prune = 'on'`) and `auth_audit_logs_no_truncate_trg` (blocks `TRUNCATE`). |
| `two_factor_legacy_reset_notices` | *(No TypeORM entity — raw SQL only)* | PK/FK `user_id → users(id) ON DELETE CASCADE`, `reset_at`, `notified_at`. Populated by irreversible migration `…0004` and drained by `LegacyTwoFactorResetNotifier`. |

## Repository & transaction patterns

- **Custom repositories:** Extend `BaseRepository<T>` ([base.repository.ts](../../src/infrastructure/database/base.repository.ts)) and use `this.getRepo(entityManager)` on every query/write so callers can compose atomic transactions.
- **Unit of work:** [TransactionService](../../src/infrastructure/database/transaction.service.ts):
  - `runInTransaction(async (manager) => ...)` runs `dataSource.transaction(...)` inside a CLS transaction scope.
  - **Nesting rule:** Calling `runInTransaction` inside an active transaction throws outside production (`TRANSACTION_NESTED_GUARD=throw` default) and logs an error in production (`log` default). Always pass `manager` down instead of nesting.
  - **Outbox hooks:** `TransactionService.afterCommit(manager, cb)` runs callbacks only after DB commit succeeds (used for Redis fencing, cookies, mail, and audit events). `afterExit(manager, cb)` runs on either commit or rollback.

## Pagination & query timeouts

- **Offset pagination:** [offset-paginator.ts](../../src/infrastructure/database/pagination/offset-paginator.ts) — capped at `MAX_PAGE_LIMIT = 100`, `MAX_OFFSET = 10_000`, allowlisted sort columns via [pagination-sort.helper.ts](../../src/infrastructure/database/pagination/pagination-sort.helper.ts).
- **Cursor/keyset pagination:** [cursor-paginator.ts](../../src/infrastructure/database/pagination/cursor-paginator.ts) — aligns with `("created_at", "id")` indexes, sets `DateStyle = ISO` inside a transaction to preserve PostgreSQL microsecond precision (`created_at::text`), and encodes opaque cursors via `CursorCodec`.
- **Bounded timeouts:** [db-timeout.util.ts](../../src/infrastructure/database/pagination/db-timeout.util.ts) sets `SELECT set_config('statement_timeout', $1, true)` inside the transaction.

## Migration strategy & safety rules

1. **Always build first:** `data-source.ts` reads `dist/**/*.entity.js` and `dist/infrastructure/database/migrations/*.js`. Run `npm run build` before any migration command.
2. **Never edit applied migrations.** Add a new sequential timestamped migration in `src/infrastructure/database/migrations/` (current latest: `1770000000008-AddPhase3PerformanceIndexes.ts`).
3. **Zero schema drift:** `test/migrations.migration.int-spec.ts` asserts `dataSource.driver.createSchemaBuilder().log().upQueries` is `[]` after all migrations run. Keep entity `@Index` / `@Check` names and SQL defaults identical to migration SQL (omit `DESC` on B-tree indexes unless required).
4. **Reversible DDL:** Write exact `down(queryRunner)` statements (drop triggers/functions before tables). Note that `1770000000004-ResetLegacyEmailOtpTwoFactor.ts` is an intentional irreversible floor whose `down()` throws `/irreversible/i`.
5. **Verification:** Always run `npm run build && npm run test:migrations && npm run test:integration` after schema changes.

**When to update this doc:** Whenever tables, columns, indexes, triggers, migrations, or `TransactionService` / paginator behavior change.
