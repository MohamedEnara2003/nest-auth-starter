# Backend Architectural Review Checklist (`nest-auth-starter`)

Run this checklist when reviewing any new feature design or `docs/*-plan.md` document.

## 1. Module Graph & DI Hygiene
- [ ] Zero circular imports between feature modules (`AuthModule`, `UsersModule`, `SessionsModule`, `TotpModule`, `OAuthModule`, `AuditModule`, etc.).
- [ ] Infrastructure services (`TransactionService`, `PepperService`, `CacheService`) have zero knowledge of feature modules.
- [ ] Global modules (`CommonModule`, `ClsModule`, `ScheduleModule`, `EventEmitterModule`) are registered exactly once.
- [ ] No unintended changes to `AppModule`'s `APP_GUARD` array (`CookieCsrfGuard`, `AccessTokenGuard`, `CustomThrottlerGuard`).

## 2. Transactions, Concurrency & Failure Semantics
- [ ] No nested `TransactionService.runInTransaction` calls (always pass `EntityManager` down).
- [ ] No best-effort DB writes acquiring a second pool connection while holding an open transaction.
- [ ] Per-transaction post-commit / post-exit hooks are keyed by `EntityManager` (safe for concurrent transactions in one request), and each callback is isolated in `try/catch`.
- [ ] Post-commit external side effects (Redis activation, cookies, mail) have documented compensation and observability semantics on failure.
- [ ] Async event listeners wrap handler bodies in `try/catch` (no unhandled rejections) and drain in-flight work on graceful shutdown.

## 3. PostgreSQL, Indexing & Pagination
- [ ] Every keyset predicate `("created_at", "id") < ($c::timestamptz, $i::uuid)` is backed by a matching composite index (`("created_at", "id")` or `("user_id", "created_at", "id")`), verified by `EXPLAIN (FORMAT JSON)` for both page 1 and page 2 with no top-level `Sort` node.
- [ ] Cursor timestamps avoid JS `Date` millisecond truncation (`SET LOCAL DateStyle = 'ISO'` + verbatim `created_at::text`).
- [ ] Read endpoints enforce bounded time windows and `SET LOCAL statement_timeout` -> `504 GATEWAY_TIMEOUT`.
- [ ] Batched maintenance jobs use `FOR UPDATE SKIP LOCKED`, cap batches per tick, and log backlog alerts.

## 4. Security, Privacy & Operational Readiness
- [ ] Server-generated correlation IDs (never trust client `X-Request-Id` as authoritative).
- [ ] Sensitive responses set `Cache-Control: no-store` via `installAuthNoStoreHook`.
- [ ] No raw PII, tokens, or filter values leaked into logs or user-facing projections; rotated-pepper lookups cover all configured pepper versions.
- [ ] Every new env var is validated in `src/config/env.schema.ts` with safe defaults and cross-field checks.
- [ ] Integration tests respect `fileParallelism: false` and safely clean trigger-protected tables.
