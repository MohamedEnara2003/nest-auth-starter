# PostgreSQL & TypeORM Schema Patterns (`nest-auth-starter`)

## Schema Parity (`schemaDiff.upQueries === []`)
`test/migrations.migration.int-spec.ts` asserts:
```ts
const schemaDiff = await dataSource.driver.createSchemaBuilder().log();
expect(schemaDiff.upQueries).toEqual([]);
```
Common causes of unexpected non-empty `upQueries`:
- Mismatched constraint or index names between `@Check` / `@Index` and migration SQL.
- TypeORM defaults written differently from SQL defaults (use `default: () => "'{}'::jsonb"` or matching SQL expressions).
- Adding `DESC` in raw SQL `CREATE INDEX` when TypeORM `@Index(['col'])` expects default ascending order.
- Note: TypeORM's schema builder ignores custom PL/pgSQL functions and triggers, so custom triggers will not break `schemaDiff.upQueries === []`, but they **must** be verified explicitly via `pg_trigger` and behavioral tests.

## Round-Trip Floor in `test/migrations.migration.int-spec.ts`
- Migration `1770000000004-ResetLegacyEmailOtpTwoFactor.ts` (`src/infrastructure/database/migrations/1770000000004-ResetLegacyEmailOtpTwoFactor.ts`) is an intentionally irreversible data migration whose `down()` throws `/irreversible/i`.
- In `test/migrations.migration.int-spec.ts`, the main round-trip test calls `undoLastMigration()` sequentially from the newest migration (`1770000000007+` -> `1770000000006` -> `1770000000005`), asserts one further `undoLastMigration()` rejects with `/irreversible/i` at `1770000000004`, and then re-runs `runMigrations()` asserting `1770000000005..latest` re-apply with `postRoundTripDiff.upQueries === []`. Always insert new migration undo/reapply assertions at the top of that unwind sequence.

## Trigger & Constraint Conventions
- Always test PostgreSQL `CHECK` constraints and triggers in a migration-backed integration suite (`dropSchema: true` + `runMigrations()`), because `dataSource.synchronize()` does **not** install migration triggers.
- When adding immutability or `BEFORE DELETE` / `BEFORE TRUNCATE` triggers, gate controlled maintenance/test deletes on a transaction-local flag set via parameterized `SELECT set_config('app.<flag>', 'on', true)` inside `dataSource.transaction(...)` (follow `test/helpers/reset-audit-logs.ts`) so shared `_integration_test` suites clean up safely.

## High-Traffic & Locking Rules
- Avoid DB enum `CHECK` constraints on rapidly growing taxonomy columns (guard with length checks in PostgreSQL + strict TypeScript enums/maps) to prevent `ACCESS EXCLUSIVE` full-table scans on future additions.
- Use `FOR UPDATE SKIP LOCKED` in batched cron/retention cleanup queries so multiple replicas never lock-contend.
- Align composite B-tree index column order with keyset pagination predicates (e.g., `("created_at", "id")` for `("created_at", "id") < ($1::timestamptz, $2::uuid) ORDER BY "created_at" DESC, "id" DESC`) and verify with `EXPLAIN (FORMAT JSON)`.

## Commands
- `npm run migration:generate` — builds `dist/` and generates a migration against `dist/infrastructure/database/data-source.js`.
- `npm run migration:run` / `npm run migration:revert` — builds `dist/` and runs or reverts against configured `DB_URL`.
- `npm run test:migrations` — builds `dist/` and runs `vitest.config.migrations.ts` with `MIGRATION_TEST_DB=true`.
