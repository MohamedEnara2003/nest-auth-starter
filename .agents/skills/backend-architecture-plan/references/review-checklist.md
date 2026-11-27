# Backend Architectural Review Checklist (`nest-auth-starter`)

Run this checklist when reviewing any new subsystem design or `docs/*-plan.md` document.

## 1. Module Graph & DI Hygiene
- [ ] Zero circular imports between feature modules (`AuthModule`, `UsersModule`, `SessionsModule`, `TotpModule`, `OAuthModule`, `AuditModule`, `AdminModule`, etc.).
- [ ] Infrastructure services (`TransactionService`, `PepperService`, `CacheService`) have zero imports from `src/modules/`.
- [ ] Global modules (`CommonModule`, `ClsModule`, `ScheduleModule`, `EventEmitterModule`) are registered exactly once.
- [ ] No unintended changes to `AppModule`'s `APP_GUARD` array (`CookieCsrfGuard`, `AccessTokenGuard`, `CustomThrottlerGuard`).

## 2. Transactions, Concurrency & Failure Semantics
- [ ] No nested `TransactionService.runInTransaction` calls (always pass `EntityManager` down).
- [ ] No best-effort DB writes acquiring a second pool connection while holding an open transaction.
- [ ] Per-transaction post-commit / post-exit hooks (`afterCommit` / `afterExit`) are keyed by `EntityManager` and isolated in `try/catch`.
- [ ] Post-commit external side effects (Redis activation/fencing, cookies, mail) have documented compensation and observability semantics on failure.
- [ ] Async event listeners wrap handler bodies in `try/catch` (no unhandled rejections) and drain in-flight work on graceful shutdown.

## 3. PostgreSQL, Indexing & Read Queries
- [ ] Parameterized transaction-local settings use `SELECT set_config('statement_timeout', $1, true)` (never unparameterized string interpolation).
- [ ] When keyset pagination is specified, every predicate `("created_at", "id") < ($c::timestamptz, $i::uuid)` is backed by a matching composite index (`("created_at", "id")` or `("user_id", "created_at", "id")`), verified by `EXPLAIN (FORMAT JSON)` with no top-level `Sort` node, and cursors avoid JS `Date` millisecond truncation (`SELECT set_config('DateStyle', 'ISO', true)` + `created_at::text`).
- [ ] If a plan specifies `504 GATEWAY_TIMEOUT` on query timeout, explicit mapping of PostgreSQL SQLSTATE `57014` (`query_canceled`) is included in the implementation scope.
- [ ] Batched maintenance jobs use `FOR UPDATE SKIP LOCKED`, cap batches per tick, and log backlog alerts.

## 4. Security, Contracts & Operational Readiness
- [ ] Server-generated correlation IDs (`installRequestContextHook`); client `X-Request-Id` is never trusted unconditionally.
- [ ] Sensitive responses enforce `Cache-Control: no-store` via `installAuthNoStoreHook` (`src/common/http/auth-no-store.hook.ts`).
- [ ] No raw PII, tokens, or filter values leaked into logs or user-facing DTOs; rotated-pepper lookups cover all configured versions (`PepperService.hashForAllVersions` / `hashPairsForAllVersions`).
- [ ] Every new env var is validated in `src/config/env.schema.ts` with safe defaults and cross-field checks.
- [ ] Any HTTP endpoint, DTO, or auth contract change includes regenerating `openapi.json` (`npm run openapi:export`) and updating affected `docs/frontend/` specs if applicable.
- [ ] Integration tests respect `fileParallelism: false` (`vitest.config.integration.ts`) and safely clean trigger-protected tables (`test/helpers/reset-audit-logs.ts`).
