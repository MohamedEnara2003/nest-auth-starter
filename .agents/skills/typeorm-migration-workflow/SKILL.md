---
name: typeorm-migration-workflow
description: >-
  Use this skill when adding or modifying TypeORM entities, PostgreSQL tables,
  columns, indexes, CHECK constraints, or triggers in nest-auth-starter.
  Enforces reversible migrations, zero schema drift (schemaDiff.upQueries === []),
  and full migration round-trip verification.
---

# TypeORM & PostgreSQL Migration Workflow (`nest-auth-starter`)

Follow this procedure for every schema change. For repo-specific PostgreSQL DDL and testing patterns, read [schema-patterns.md](./references/schema-patterns.md).

## Steps

1. **Design or update the TypeORM entity:**
   - Extend `AbstractCreatedEntity` (append-only tables with `id` + `created_at` only) or `AbstractEntity` (with `updated_at`) from `@infrastructure/database/data-access/abstract.entity.js`.
   - Use `enumCheck(column, Enum)` from `@infrastructure/database/data-access/enum-check.js` for low-churn enum `CHECK` constraints so migration SQL and entity metadata stay identical.
   - Declare all indexes via `@Index(...)` with exact names matching migration SQL. Omit `DESC` on B-tree columns unless required, because PostgreSQL scans B-trees backward in `O(log n)` and omitting `DESC` keeps TypeORM schema diffing exact.

2. **Author the migration in `src/infrastructure/database/migrations/`:**
   - Check the highest existing migration timestamp in `src/infrastructure/database/migrations/` and increment sequentially (e.g., `1770000000006-<DescriptiveName>.ts`).
   - Write explicit, deterministic PostgreSQL SQL in `up(queryRunner)` and a clean, exact reverse in `down(queryRunner)` (drop triggers/functions before tables, restore prior constraints verbatim).
   - If a data migration is intentionally irreversible, throw a clear `Error` containing `irreversible` in `down()` and test that behavior explicitly.

3. **Keep `getDataSourceOptions` discovery intact:**
   - `src/infrastructure/database/data-source.ts` loads compiled `dist/**/*.entity.js` and `dist/infrastructure/database/migrations/*.js` with `synchronize: false`. Always run `npm run build` before running migrations or migration tests.

4. **Update migration and repository integration tests:**
   - Update `test/migrations.migration.int-spec.ts` to verify:
     - All migrations apply cleanly on an empty database (`dropSchema: true` + `runMigrations()`).
     - `dataSource.driver.createSchemaBuilder().log().upQueries` is strictly `[]` (zero schema drift between entities and migrations).
     - New columns, constraints, indexes, and triggers exist after `up()`, are cleanly removed/restored on `undoLastMigration()`, and re-apply cleanly on a second `runMigrations()`.
   - For repository integration tests that exercise triggers or exact PostgreSQL constraints, initialize the `DataSource` with `dropSchema: true` + `runMigrations()` (not `synchronize()`).

5. **Run the verification gate:**
   ```bash
   npm run build && npm run lint && npm run test:migrations && npm run test:integration
   ```
   Confirm `schemaDiff.upQueries` is empty, `undoLastMigration()` passes, and all existing integration suites remain green.
