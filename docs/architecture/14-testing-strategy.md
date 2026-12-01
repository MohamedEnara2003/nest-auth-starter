# 14: Testing Strategy

## Contents
- [Test suites and Vitest configurations](#test-suites-and-vitest-configurations)
- [Database and Redis isolation in tests](#database-and-redis-isolation-in-tests)
- [Helpers, mocks, and fixtures](#helpers-mocks-and-fixtures)
- [Required tests by change type](#required-tests-by-change-type)
- [Commands and CI quality gates](#commands-and-ci-quality-gates)

## Test suites and Vitest configurations

All test suites use **Vitest 4** with `unplugin-swc` and `vite-tsconfig-paths`:

| Suite | Config file | Pattern | Scope |
|---|---|---|---|
| Unit | [vitest.config.ts](../../vitest.config.ts) | `**/*.spec.ts` | Co-located unit tests for services, guards, pipes, filters, DTOs, helpers, config schema |
| Integration | [vitest.config.integration.ts](../../vitest.config.integration.ts) | `test/**/*.int-spec.ts` | HTTP & repository tests against real PostgreSQL + Redis (`fileParallelism: false`, `30s` timeout) |
| Migrations | [vitest.config.migrations.ts](../../vitest.config.migrations.ts) | `test/**/*.migration.int-spec.ts` | Clean schema migration apply, `schemaDiff.upQueries === []`, round-trip `undoLastMigration()` + reapply (`fileParallelism: false`, `60s` timeout) |
| E2E | [vitest.config.e2e.ts](../../vitest.config.e2e.ts) | `**/*.e2e-spec.ts` | End-to-end app bootstrap & HTTP smoke tests (`fileParallelism: false`, `30s` timeout) |

## Database and Redis isolation in tests

Managed by [test/integration/setup.ts](../../test/integration/setup.ts):
- **PostgreSQL:** Creates/connects to a dedicated database whose name must match `*_integration_test` (`nest_auth_starter_integration_test`, or `nest_auth_starter_migrations_integration_test` when `MIGRATION_TEST_DB=true`).
- **Redis:** Forces Redis DB `/15` (`INTEGRATION_REDIS_URL` or local Redis with pathname `/15`), throwing if another DB index is configured.
- **Sequential execution:** `fileParallelism: false` is mandatory because integration suites share the `_integration_test` DB and Redis `/15`.
- **Dynamic `AppModule` import:** Integration tests that mutate env vars in `beforeAll` (e.g., OAuth tests) dynamically `await import('../src/app.module.js')` after setting `process.env` so `ConfigModule` evaluates the test values.

## Helpers, mocks, and fixtures

- [test/helpers/mock-oidc-provider.ts](../../test/helpers/mock-oidc-provider.ts) — local mock Google OIDC server for `test/oauth-http.int-spec.ts`.
- [test/helpers/flush-audit-events.ts](../../test/helpers/flush-audit-events.ts) — waits for async `EventEmitter2` audit listeners to settle before asserting DB rows.
- [test/helpers/reset-audit-logs.ts](../../test/helpers/reset-audit-logs.ts) — resets `auth_audit_logs` inside a transaction using `SELECT set_config('app.audit_prune', 'on', true)` so the immutability trigger allows test cleanup.

## Required tests by change type

| Change type | Required tests |
|---|---|
| Service / helper / DTO / guard / pipe | Co-located `*.spec.ts` unit test |
| New or modified HTTP endpoint | `*.spec.ts` + HTTP integration test (`test/*.int-spec.ts`) + `npm run openapi:export` |
| Repository query or PostgreSQL constraint | Repository integration test (`test/*.int-spec.ts`) |
| Entity or migration change | `test/migrations.migration.int-spec.ts` (verify zero drift + round-trip) |
| Env variable / production check | `src/config/env.schema.spec.ts` + `npm run check:deploy-config` |
| i18n key additions | `src/common/i18n/i18n.module.spec.ts` (en/ar parity) |

## Commands and CI quality gates

```bash
npm run lint                 # oxlint --type-aware src/ test/
npm run typecheck            # tsc -p tsconfig.build.json --noEmit && tsc -p tsconfig.spec.json --noEmit
npm run build                # nest build (required before migrations / integration)
npm test                     # unit tests
npm run check:deploy-config  # verifies ALLOW_INSECURE_INTERNAL_NETWORK is not true in prod configs
npm run test:migrations      # builds + runs migration round-trip suite
npm run test:integration     # builds + runs integration suite
npm run test:e2e             # runs e2e suite
npm run openapi:export       # exports openapi.json (CI checks git diff --exit-code openapi.json)
```

All of the above (plus `npm audit --omit=dev`) run in [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) against `postgres:16-alpine` and `redis:7-alpine`.

**When to update this doc:** Whenever Vitest configs, test setup/isolation, helpers, or CI gates change.
