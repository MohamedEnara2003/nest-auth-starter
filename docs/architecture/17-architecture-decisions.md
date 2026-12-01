# 17: Architecture Decisions and Findings

## Contents
- [Established architecture decisions](#established-architecture-decisions)
- [Architecture findings and recommendations](#architecture-findings-and-recommendations)

## Established architecture decisions

> **Note:** Earlier `docs/*-plan.md` files were deleted in the working tree. Where historical design documents are absent, rationales below are marked **Inferred rationale**.

| # | Decision | Context & Reason | Consequences | Alternatives |
|---|---|---|---|---|
| ADR-01 | **NestJS 12 on Fastify 5** (`@nestjs/platform-fastify`) | High-throughput JSON API with native Fastify cookie, helmet, and `onRequest`/`onSend` hook control (*Inferred rationale*). | Must use `FastifyRequest`/`FastifyReply`; Express middleware is incompatible. | Express (`@nestjs/platform-express`). |
| ADR-02 | **Modular monolith with IAM aggregate** | Single deployable binary grouping cohesive IAM sub-modules (`auth`, `users`, `sessions`, `credentials`, `otp`, `totp`, `oauth`, `auth-audit`) under `IamModule` (*Inferred rationale*). | Low operational overhead; requires discipline to keep module graph acyclic. | Microservices or Clean/Hexagonal per-module rings. |
| ADR-03 | **Explicit PostgreSQL migrations (`synchronize: false`, `migrationsRun: false`)** | Production schema safety; supports custom `CHECK` constraints, partial indexes, and PL/pgSQL triggers (`auth_audit_logs_immutable_trg`). | Must run `npm run build` before migrations; schema parity enforced by `test/migrations.migration.int-spec.ts`. | TypeORM `synchronize: true` (unsafe) or Prisma. |
| ADR-04 | **Redis + Lua for ephemeral security state; fail-closed** | Atomic state transitions (OTP cooldowns, login/TOTP/step-up lockouts, single-use challenges, session `jti` fencing) across replicas (*Inferred rationale*). | Redis outage returns HTTP `503` on auth/throttled routes instead of bypassing security checks. | PostgreSQL-only state (higher write load) or fail-open Redis. |
| ADR-05 | **RS256 JWTs (`10` min) + rotating HttpOnly refresh cookies** | Asymmetric verification with `kid` key rotation (`JWT_PREVIOUS_PUBLIC_KEYS`) plus server-side session revocation and reuse detection (*Inferred rationale*). | Requires Origin CSRF protection (`CookieCsrfGuard`) on cookie-bearing unsafe requests. | Stateful opaque access tokens or HS256 shared secrets. |
| ADR-06 | **Versioned HMAC peppers (`HMAC_PEPPERS`) + separate `REDIS_KEY_SECRET`** | Domain-separated (`HashPurpose`) HMACs allow pepper rotation without invalidating active Redis lockouts/OTPs. | Must maintain old pepper versions in `HMAC_PEPPERS` during rotation windows. | Single static pepper or unpeppered SHA-256. |
| ADR-07 | **Event-driven async audit logging (`EventEmitter2` → `auth_audit_logs`)** | Decouples audit persistence from auth/TOTP hot paths (`SECURITY_EVENTS.*`) and preserves audit history past user deletion (*Inferred rationale*). | Audit rows are eventually consistent (~async tick); tests must use `flushAuditEvents`. | Synchronous DB writes in every service (couples modules and slows responses). |
| ADR-08 | **BullMQ for outbound mail** | Offloads SMTP latency and adds retries/backoff (`MailProducer` → `MailProcessor`) (*Inferred rationale*). | Requires Redis; `QUEUE_WORKERS_ENABLED` allows separating API and worker roles. | Synchronous `nodemailer` calls in request handlers. |
| ADR-09 | **Zod for env validation; `class-validator` for DTOs** | Fail-fast startup validation with production TLS/entropy checks (`env.schema.ts`) while keeping Nest Swagger/DTO ergonomics (*Inferred rationale*). | Two validation libraries in `package.json`, clearly separated by boundary. | `joi` or `class-validator` for env. |
| ADR-10 | **Vitest 4 + SWC & `oxlint --type-aware`** | Fast ESM TypeScript test execution and linting (*Inferred rationale*). | Custom SWC/Vitest configs per suite (`unit`, `integration`, `migrations`, `e2e`). | Jest + ESLint. |

---

## Architecture findings and recommendations

This section records **existing architectural issues** observed during analysis. **None of these were modified** (documentation-only scope).

| # | Area | Current implementation | Existing architectural issue | Recommended future improvement |
|---|---|---|---|---|
| F-01 | Root guard wiring | `AppModule` imports `CookieCsrfGuard` and `AccessTokenGuard` directly from `@modules/iam/auth/guards/*` and registers them as `APP_GUARD`. | Root composition depends on internal paths of a feature module (`auth/guards/`). | Move guard interfaces/tokens or re-export them cleanly via `IamModule` / `common/`, or register them in `IamModule` if global guard order is preserved. |
| F-02 | CLI module encapsulation | `SuperAdminInitializationModule` registers `SessionRevocationWriter` (internal to `SessionsModule`, not exported) as its own provider. | Bypasses `SessionsModule` public boundary; duplicates provider registration. | Export a dedicated revocation method on `SessionsService` (or export `SessionRevocationWriter` intentionally) and import `SessionsModule`. |
| F-03 | Barrel file | `src/infrastructure/queue/index.ts` exists and re-exports queue primitives. | Contradicts the project convention against `index.ts` barrel files. | Replace barrel imports with direct `.js` file imports and remove `src/infrastructure/queue/index.ts`. |
| F-04 | Common-layer test import | `src/common/decorators/validations/second-factor.decorator.spec.ts` imports DTOs from `@modules/iam/*`. | Test-only inversion of the `modules → common` dependency direction. | Use local test fixture DTO classes inside the `.spec.ts` file. |
| F-05 | File naming & placement | Both `src/modules/iam/auth-audit/auth-audit.service.ts` (`AdminAuthAuditService`) and `src/modules/iam/auth-audit/services/auth-audit.service.ts` (`AuthAuditService`) exist. Also `auth-state.service.spec.ts` sits in `modules/iam/auth/` while `AuthStateService` is in `infrastructure/redis/services/`. | Ambiguous filenames (`auth-audit.service.ts`) and misplaced spec file make navigation harder. | Rename root `auth-audit.service.ts` to `admin-auth-audit.service.ts` and move `auth-state.service.spec.ts` next to `auth-state.service.ts`. |
| F-06 | Config & docs hygiene | `.env.example` defines `PASSWORD_RESET_RETENTION_DAYS=7` twice (lines 78 and 149); `@nestjs/observe` and `@fastify/static` are unused in `src/`. | Minor config duplication and unused dependencies. | Deduplicate `.env.example` and prune unused packages if not planned. |
| F-07 | Stale agent skill paths | `.agents/skills/nestjs-auth-feature/` and `backend-architecture-plan/` reference `src/modules/iam/admin/...` and `src/modules/iam/audit/events/`. | Actual paths are `src/common/decorators/admin/` and `src/modules/iam/auth-audit/events/`. | Update the workspace skill reference paths to match `src/`. |
| F-08 | `RedisModule` imports | Several modules import `RedisModule` explicitly despite `@Global()`. | Harmless, but inconsistent across modules. | Standardize on either relying on `@Global()` or explicit imports everywhere. |
| F-09 | `two_factor_legacy_reset_notices` | Accessed via raw SQL in `LegacyTwoFactorResetNotifier` with no TypeORM entity. | Intentional for migration-only table, but invisible to TypeORM entity inspection. | Keep documented in `06-database-architecture.md` (done) or remove table once legacy rollout completes. |

**When to update this doc:** Whenever a major architectural decision is made or an architectural finding is resolved.
