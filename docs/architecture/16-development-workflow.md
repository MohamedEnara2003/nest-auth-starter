# 16: Development Workflow

## Contents
- [Standard workflow for any change](#standard-workflow-for-any-change)
- [Workflow by change type](#workflow-by-change-type)

## Standard workflow for any change

1. Inspect affected modules, `src/app.module.ts`, and relevant `docs/architecture/*.md` files.
2. Verify module boundaries (no cycles, no `common/`/`infrastructure/` → `modules/` imports).
3. Plan DB, security, i18n, and OpenAPI impacts before editing.
4. Implement following existing patterns (`BaseRepository`, `TransactionService`, `AppException`, `@AuthThrottle`).
5. Add or update unit (`*.spec.ts`) and integration (`test/*.int-spec.ts`) tests.
6. Run the required validation gates and update affected `docs/architecture/` files.

## Workflow by change type

### New feature module or endpoint
1. Follow [05-module-development-guide.md](05-module-development-guide.md) and [07-api-design-guidelines.md](07-api-design-guidelines.md).
2. Add any new i18n keys to **both** `src/i18n/en/*.json` and `src/i18n/ar/*.json`.
3. Validate:
   ```bash
   npm run lint && npm run typecheck && npm run build && npm test && npm run openapi:export && npm run test:integration
   ```

### Bug fix
1. Write a failing unit or integration test reproducing the bug.
2. Apply the minimal fix without altering unrelated comments or modules.
3. Validate: `npm run lint && npm run typecheck && npm test` (plus `npm run test:integration` if DB/Redis/HTTP behavior changed).

### Refactoring
1. Check [04-module-boundaries-and-dependencies.md](04-module-boundaries-and-dependencies.md) and [15-code-conventions.md](15-code-conventions.md).
2. Keep public exports and `openapi.json` contracts unchanged unless intended.
3. Validate: `npm run lint && npm run typecheck && npm run build && npm test && npm run test:integration`.

### Database schema change
1. Update/add entity in `*/entities/*.entity.ts` and author a sequential migration in `src/infrastructure/database/migrations/`.
2. Update `test/migrations.migration.int-spec.ts` round-trip unwind assertions.
3. Validate:
   ```bash
   npm run build && npm run lint && npm run test:migrations && npm run test:integration
   ```

### Configuration / environment change
1. Update `src/config/env.schema.ts`, `src/config/env.schema.spec.ts`, `.env.example`, `.env.test`, `test/integration/setup.ts`, and `scripts/export-openapi.mjs`.
2. Validate: `npm run lint && npm test && npm run check:deploy-config && npm run openapi:export`.

**When to update this doc:** Whenever npm scripts, CI gates, or team development workflows change.
