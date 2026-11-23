# Refactoring Roadmap — Nest Auth Starter

**Purpose:** Plan only incremental reliability, security, and maintainability work for the existing modular monolith. This roadmap does not authorize product-feature implementation or an architecture redesign.

**Reviewed against:** the current `src/`, `test/`, `docs/auth-plan.md`, package/config files, and the five phase documents on 2026-11-21.

## 1. Guardrails and current architecture

Keep the existing `common/`, `infrastructure/`, and `modules/` boundaries. Preserve the PostgreSQL-first data model; TypeORM migrations remain authoritative (`synchronize: false`, `migrationsRun: false`). Keep `class-validator` DTOs at HTTP boundaries and the Zod environment schema. Do not add CQRS, event buses, entity-specific repository interfaces, domain-event wrappers, a permissions system, or microservices.

Preserve the current authentication design:

- Argon2id password hashes with versioned HMAC peppers.
- RS256 access JWTs with `kid` rotation.
- Opaque rotating refresh tokens, reuse grace handling, and HttpOnly cookies.
- PostgreSQL-first session revocation followed by the Redis `auth:revoked:{sid}` fence and active-JTI deletion.
- Redis Lua scripts and their existing `{id}` hash tags.
- The Stage 7 generic `401` response for login failures, including an active login lock. Do not expose lock state, `Retry-After`, or a distinct status on that path. Route throttling may still return `429`.

The plan's module graph and request flow are documented here; phase work must preserve them unless a finding below specifically changes ownership:

```text
Fastify → global throttling / cookie-CSRF / access-token guards
         → DTO validation → controller → module service
         → PostgreSQL / Redis / BullMQ
         → response interceptor or exception filter

AppModule
  ├─ Common: i18n, logger, validation, response and exception handling
  ├─ Infrastructure: database, Redis, JWT, cookies, throttler, queue/mail, crypto
  └─ Feature modules: auth, users, OTP, sessions, health
```

## 2. Triage rules

Every audited finding is assigned one bucket:

- **ADOPT:** A verified correctness/security defect or a focused cleanup that fits existing boundaries. Implement only the listed behavior; add regression tests.
- **DEFER / PRODUCT WORK:** The endpoint or behavior is a product feature, not refactoring. Its current placeholder must return `501 Not Implemented` until a separate product decision and implementation.
- **EXCLUDE:** Conflicts with the established contract, is unsupported by the current architecture, duplicates an existing owner, or lacks concrete value. Do not implement from these phase documents.

Statuses describe the current working tree, not whether a task is planned:

- **Open:** verified issue remains.
- **Partially Addressed:** a relevant fix or test exists, but the root issue remains.
- **Addressed:** the scoped finding is fixed and covered by validation.
- **Excluded:** intentionally not part of this refactoring plan. It does not imply the runtime concern is fixed.

## 3. Decision matrix

| ID | Finding / decision | Bucket | Current status |
|---|---|---|---|
| SEC-01 | Refresh cookie uses `/auth`, which does not match the `/api/v1/auth/*` routes; use a path that covers the real routes and test a browser round trip. | ADOPT | Addressed |
| CFG-01 | Fastify proxy trust is read from raw environment values before validated config; resolve it from one validated snapshot and validate CIDRs. | ADOPT | Addressed |
| INF-01 | Redis readiness never pings Redis and readiness ignores Redis-down status. | ADOPT | Addressed |
| API-01 | Auth placeholders report success; make unimplemented routes fail closed with 501. | ADOPT | Addressed |
| AUTH-01 | The dummy password hash is generated on the first unknown-email login, adding a hash operation to that request. Prepare it before request handling and test the path. | ADOPT | Addressed |
| AUTH-02 | The unknown-user dummy verifier swallows all errors, including Argon2 queue failures. Preserve service/infrastructure failures while maintaining generic credential failures. | ADOPT | Addressed |
| AUTH-03 | An active login lock skips password verification and can expose lock state through timing. Perform dummy verification while preserving the generic `401` body and headers. | ADOPT | Addressed |
| SEC-02 | Default cookies are not HttpOnly outside production; make the default secure in every environment. | ADOPT | Addressed |
| API-02 | User/session placeholders return a fabricated profile or empty success; fail closed with 501. | ADOPT | Addressed |
| PRODUCT-01 | Password reset/change, OAuth, login challenge/OTP, profile/account changes, 2FA, account linking, and session listing are feature work, not refactoring. Keep unimplemented routes at 501 until separately approved and designed. | DEFER / PRODUCT WORK | Deferred |
| AUTHZ-01 | Role authorization is not wired and the guard's no-metadata/mismatch behavior is wrong. Make the existing enum-based role guard usable without adding a permission framework. | ADOPT | Addressed |
| INF-02 | OTP resend/verification lifecycle has a shared-key/TTL defect. OTP lifecycle internals belong only to `docs/refactors/refactor-otp-lifecycle.md`; do not duplicate them here. | EXCLUDE from this roadmap | Excluded |
| API-03 | JWT verification throws untyped `UnauthorizedException`s instead of the existing application error contract. | ADOPT | Addressed |
| SVC-01 | `AuthService` is oversized and has unused injections/duplicated token-response literals; decompose incrementally by use case after characterization tests. | ADOPT | Addressed |
| SEC-03 | Console mail provider logs OTP-bearing HTML. Never log email bodies or OTP values, even at debug level. | ADOPT | Addressed |
| CFG-02 | Environment schema accepts settings that are unused or misleading, including a process-level threadpool setting. Remove only genuinely inert settings or implement and test them. | ADOPT | Addressed |
| CFG-03 | Runtime config is read from raw environment values; the worker-disable switch can treat string `'false'` as truthy. Centralize application settings in validated config. | ADOPT | Addressed |
| API-04 | Retry metadata has seconds and milliseconds representations; a millisecond value can be omitted from `Retry-After`. Use milliseconds internally and convert once at the HTTP boundary. | ADOPT | Addressed |
| API-05 | The former proposal to return 429/`Retry-After` for an identifier lock conflicts with the Stage 7 generic-401 contract. | EXCLUDE | Excluded |
| MOD-01 | Application-wide guards are registered by a feature module; make their ownership explicit at the application composition root. | ADOPT | Addressed |
| MOD-02 | Scheduler initialization is owned by the database module. Move scheduling ownership to the application root; keep explicit imports where they aid module clarity. | ADOPT | Addressed |
| INF-03 | Redis Cluster cross-slot behavior is not a supported deployment mode: the app creates a standalone ioredis client, not a cluster client. Do not add Cluster support or hash-tag complexity as a refactoring task. | EXCLUDE | Excluded |
| INF-04 | Queue defaults/backoffs/retention conflict. Consolidate defaults and expire OTP jobs per job type, without applying OTP expiry to unrelated mail. | ADOPT | Addressed |
| SVC-02 | Session persistence also owns scheduled maintenance and retry loops. Extract only the maintenance/revocation responsibilities with behavior tests. | ADOPT | Addressed |
| SVC-03 | Session finalization is duplicated. Extract only the shared, proven session-issuance flow; keep refresh-specific recovery separate. | ADOPT | Addressed |
| INF-05 | Structured-key redaction was made more precise in Stage 7, but message strings, logger context, and stream lifecycle remain unresolved. | ADOPT | Addressed |
| DB-01 | Wire `revoked_by` where an actor exists and `last_used_at` on successful refresh; drop only verified dead credential/token-version columns, never reserved starter fields. Document dropped-data rollback as irreversible. | ADOPT | Addressed |
| DB-02 | Baseline migration skips when `users` exists. A migration test covers a fully pre-existing schema, but not a partial schema; reject partial schemas and verify integrity. | ADOPT | Addressed |
| DB-03 | Reset/OAuth repositories are injected into `AuthService` despite no implemented use case. Remove unused injections; keep product persistence ownership for the future feature services. | ADOPT | Addressed |
| DEAD-01 | Remove only symbols proven to have no callers; keep every deletion separate from behavior changes. | ADOPT | Addressed |
| CONST-01 | Cookie options, API prefix, and access-token response TTL are duplicated. Centralize only the values that have multiple active consumers. | ADOPT | Addressed |
| TYP-01 | Throttler storage imports a private package `dist` type. Derive the return type from its public interface. | ADOPT | Addressed |
| TEST-01 | Vitest globals leak into production types and the E2E test targets a nonexistent root route. Separate test types and make E2E tests reflect the actual app. | ADOPT | Partially Addressed |
| DEP-01 | Remove an inert global cache interceptor and packages only after confirming no intended consumer/usage; do not remove dependencies speculatively. | ADOPT | Open |
| MISC-01 | Formatting has a write script but no check. Add a non-mutating format check only if it can be included in the existing validation workflow. | ADOPT | Open |
| MISC-02 | README/refactoring status and OTP ownership references were stale or incomplete. The roadmap now records the missing OTP owner explicitly; restore that document before any OTP lifecycle work. | ADOPT | Partially Addressed |

### OTP ownership note

The requested `docs/refactors/refactor-otp-lifecycle.md` does **not** exist in the current checkout (`docs/refactors/` is absent). This roadmap therefore excludes OTP script/key redesign and does not recreate its internals. Restore or provide the dedicated owner document before assigning OTP lifecycle work; this is a documentation prerequisite, not authorization to duplicate it in `docs/refactoring/`.

## 4. Deferred product work

Product features are not refactoring phases. Until separately designed and implemented, these placeholders must fail closed with `501 Not Implemented`, never fabricate a successful response:

- Password-reset request/validation/confirmation and password change.
- Google OAuth authorization/callback and future provider flows.
- Login challenge/OTP verification and resend.
- Profile editing, account deletion, email change, two-factor enrollment, and OAuth account linking.
- Session listing.

The refactoring work may make these routes honest (501) and preserve their DTO validation. It must not implement their product workflows.

## 5. Phase order and completion

The implementation sequence contained Phases 0–4. All five phase scopes are now complete. Each phase document retains the same nine required sections.

```text
Phase 0 — critical correctness/security and fail-closed contracts
   ↓
Phase 1 — error/API contracts, dead code, constants, test types
   ↓
Phase 2 — validated configuration and cookie defaults
   ↓
Phase 3 — module ownership and enum-based authorization
   ↓
Phase 4 — bounded service/data/queue/logger decomposition
```

Phase 4 followed Phases 0–3. PostgreSQL transaction boundaries, refresh rotation/reuse behavior, and DB-first revocation ordering remain unchanged.

## 6. Required characterization coverage

Before splitting authentication/session services, cover:

- Signup transaction rollback, session creation, refresh hash persistence, active-JTI activation, and cookie issuance.
- Login unknown/wrong/inactive/unverified outcomes, eager dummy-hash verification, locked-path dummy verification, Redis failure compensation, and generic 401 lockout.
- Concurrent logins at `MAX_ACTIVE_SESSIONS`, proving the oldest excess session follows DB-first revocation, fence, and Redis deletion.
- Concurrent refresh rotation/reuse races and recovery after Redis failure.
- Revocation-fence retries and the stable security event on exhaustion.

Use the existing test runners and real PostgreSQL/Redis integration setup for cross-store behavior. Do not replace these with mocks as the only evidence.

## 7. Baseline verification

Run the narrow tests for each change, then the project baseline before merging:

```text
npm run build
npm run lint
npm test
npm run check:deploy-config
npm run test:integration
npm run test:migrations
```

`npm run test:e2e` currently targets `GET /` and expects `Hello World!`, while this application serves a prefixed API. Repair that test as part of TEST-01 before treating E2E as a release gate. Do not run migrations against a production database as part of this plan.

## 8. Phase documents

| Phase | File | Scope |
|---|---|---|
| 0 | `phase-00-critical-hotfixes.md` | Cookie path, proxy trust, Redis readiness, fail-closed auth placeholders, login timing/error handling |
| 1 | `phase-01-dead-code-constants-types.md` | Fail-closed user/session placeholders, JWT/error/retry contracts, proven dead code, constants, test types |
| 2 | `phase-02-config-bootstrap-cookies.md` | Validated configuration, inert env cleanup, worker switch, HttpOnly defaults |
| 3 | `phase-03-module-graph-infra-seams.md` | Global guard/scheduler ownership and existing enum-based role authorization |
| 4 | `phase-04-service-decomposition.md` | Incremental use-case split, session maintenance ownership, queue/logger cleanup, safe data alignment |

Phase 0 is implemented in its documented six-step order. Its scoped findings are **Addressed**; the initial access-token response extraction under SVC-01 was completed there, followed by the full use-case decomposition in Phase 4.

Phase 1 is implemented in its documented seven-step order. DEAD-01, CONST-01, TYP-01, API-02, API-03, and API-04 are **Addressed**. TEST-01 is **Partially Addressed**: the TypeScript configuration half is complete; the separate E2E route repair remains open.

Phase 2 is implemented in its documented safe order. CFG-02, CFG-03, and SEC-02 are **Addressed**. Legacy environment keys are ignored by Zod, and the `.env.example` release note records which settings were inert and how to configure the remaining login lockout controls.

Phase 3 is implemented in its two documented steps. MOD-01, MOD-02, and AUTHZ-01 are **Addressed**: `AppModule` owns the global guards and scheduler, and the existing role guard supports opt-in class/handler metadata with validated role claims.

Phase 4 is implemented in its four documented bounded steps. SVC-01/02/03, INF-04/05, SEC-03, and DB-01/02/03 are **Addressed**. The build, lint, unit, PostgreSQL/Redis integration, and migration suites pass. The active phase roadmap (Phases 0–4) is complete.

### Follow-up items outside the completed phase scopes

These are not marked complete or silently folded into the phase work:

- **TEST-01 (Partially Addressed):** the test TypeScript configuration is isolated; the pre-existing E2E root-route expectation still needs a separate repair.
- **DEP-01 (Open):** confirm whether the global cache interceptor and related packages have an intended consumer before removal.
- **MISC-01 (Open):** add a non-mutating format check only when it can be included in the existing validation workflow.
- **MISC-02 (Partially Addressed):** the OTP ownership note is present, but `docs/refactors/refactor-otp-lifecycle.md` is absent from this checkout; restore it before OTP lifecycle changes.

The deferred product endpoints and excluded recommendations in the decision matrix remain outside this completed refactoring roadmap.
