# Architecture Refactoring Review — `nest-auth-starter`

**Date:** 2026-11-23 (updated 2026-11-24)  
**Scope:** System-level modular monolith refactoring (roles-only authorization, immutable migrations, unchanged public HTTP/cookie contracts).  
**Mode:** Plan only — zero source, config, migration, or test modifications.

---

## 1. Skills & conventions applied

- **`backend-architecture-plan` (`.agents/skills/backend-architecture-plan/SKILL.md`, `references/review-checklist.md`):**
  - Keep module boundaries strictly acyclic; infrastructure modules (`DatabaseModule`, `CryptoModule`, `RedisModule`, `MailModule`, `CommonModule`) must have zero imports from `src/modules/*`, and cross-module events belong in `src/common/events/`.
  - Preserve transaction and failure semantics: never nest `TransactionService.runInTransaction`, never open secondary DB connections or hold DB row locks across external network I/O, and cap batched cron loops with `FOR UPDATE SKIP LOCKED` + backlog logging.
  - Keep `AppModule`'s three global `APP_GUARD`s (`CookieCsrfGuard`, `AccessTokenGuard`, `CustomThrottlerGuard`) and single global-module registrations (`CommonModule`, `ClsModule`, `ScheduleModule`, `EventEmitterModule`) intact.
- **`nestjs-auth-feature` (`.agents/skills/nestjs-auth-feature/SKILL.md`, `references/conventions.md`):**
  - Maintain strict ESM `nodenext` imports with explicit `.js` extensions, no barrel `index.ts` files for modules/providers, and `tsconfig.json` aliases (`@common/*`, `@config/*`, `@infrastructure/*`, `@modules/*`, `@i18n/*`); use Fastify v5 types only (`FastifyRequest` / `FastifyReply`).
  - Keep `AppException` + `ErrorCode` + bilingual `src/i18n/{en,ar}/*.json` parity, `Cache-Control: no-store` via `installAuthNoStoreHook`, and `PepperService` / `HashingService` crypto invariants unchanged.
  - Gate every phase on `npm run build && npm run lint && npm test && npm run check:deploy-config` plus `npm run test:integration && npm run test:migrations` (preserving `fileParallelism: false` in `vitest.config.integration.ts`). *(Note: minor skill-vs-prompt tensions are logged in Section 9.)*
- **`typeorm-migration-workflow` (`.agents/skills/typeorm-migration-workflow/SKILL.md`, `references/schema-patterns.md`):**
  - Existing migrations in `src/infrastructure/database/migrations/` are immutable; never squash or edit them.
  - Any entity relocation must preserve `getDataSourceOptions` discovery (`dist/**/*.entity.js`), table/constraint/index metadata, and zero schema drift (`schemaDiff.upQueries === []`).
  - Migration-backed integration suites must run `npm run build` first and initialize schemas with `dropSchema: true` + `runMigrations()` when testing triggers or PostgreSQL constraints.

---

## 2. Already done

Reference: [docs/refactoring/README.md](./README.md), `phase-00..04`, [docs/implementation/README.md](../implementation/README.md), and [docs/auth-plan.md](../auth-plan.md). Do **not** re-propose:

- **Phase 0 (`phase-00-critical-hotfixes.md`):** Refresh cookie path (`REFRESH_COOKIE_PATH`), validated bootstrap `trustProxy` snapshot, Redis readiness `PING`, fail-closed placeholders, eager dummy Argon2 hash + locked-login timing parity, `JWT_ACCESS_TTL_SECONDS` response helper.
- **Phase 1 (`phase-01-dead-code-constants-types.md`):** Verified dead-code deletions (`IpUtilService`, `maskIp`, `buildExpressTrustProxy`, `error-catalog.ts`, `unsafeDecode`, `health-status.enum.ts`), centralized `API_PREFIX` & signup cookie helpers, `ThrottlerStorage` public return type, typed JWT `AppException` errors, unified `retryAfterMs`, `tsconfig.spec.json` split.
- **Phase 2 (`phase-02-config-bootstrap-cookies.md`):** Removed inert env keys (`JWT_REFRESH_SECRET`, `LOCKOUT_*`, etc.), declared missing env keys (`LOG_FILE_PATH`, `DEV_MOCK_GEO_IP`, `THROTTLE_*`, `QUEUE_WORKERS_ENABLED`), centralized `load-env.ts`, unconditional `httpOnly: true` cookie default.
- **Phase 3 (`phase-03-module-graph-infra-seams.md`):** Moved `APP_GUARD`s (`CookieCsrfGuard`, `AccessTokenGuard`, `CustomThrottlerGuard`) and `ScheduleModule.forRoot()` to `AppModule`; wired `SystemRoleEnum` JWT claim + opt-in `RolesGuard`.
- **Phase 4 (`phase-04-service-decomposition.md`):** Decomposed monolithic `AuthService` into `SignupService`, `LoginService`, `RefreshService`, `AuthSessionIssuer` + facade; extracted `SessionRevocationWriter` and `SessionMaintenanceService`; unified BullMQ job defaults; fixed `AppLogger` string redaction, transient scope, and `LogFileWriter`; hardened console mail provider.
- **Product & Audit Phases 1–7 (`docs/implementation/README.md`):** TOTP 2FA + step-up auth, password reset/change, session management, user profile/account deletion, email change, Google OAuth 2.0/OIDC (`OAuthModule`), leaf `AuditModule` (`1770000000006-AddAuthAuditLogs`), and `AdminModule` / `AdminAuthAuditModule` (`/api/v1/admin/auth-audit`).
- **Still open from `docs/refactoring/README.md:171-178`:** `MISC-01` (non-mutating format check), `MISC-02` (missing `docs/refactors/refactor-otp-lifecycle.md`). *(`TEST-01` closed in PR 1 / `Phase 5a`; `DEP-01` closed in PR 3 / `Phase 5c` by deleting inert `CacheInterceptor` & `@CachePolicy`.)*

New refactoring phases continue at **Phase 5**.

---

## 3. Current module graph

### 3.1 Mermaid dependency graph

```mermaid
graph TD
  AppModule --> ConfigModule
  AppModule --> ScheduleModule
  AppModule --> EventEmitterModule
  AppModule --> CommonModule
  AppModule --> DatabaseModule
  AppModule --> RedisModule
  AppModule --> CustomThrottlerModule
  AppModule --> CookieModule
  AppModule --> CustomJwtModule
  AppModule --> QueueModule
  AppModule --> AuditModule
  AppModule --> AdminModule
  AppModule --> HealthModule
  AppModule --> UsersModule
  AppModule --> AuthModule
  AppModule --> OtpModule
  AppModule --> SessionsModule

  CommonModule --> ClsModule
  CommonModule --> AppI18nModule
  CommonModule --> LoggerModule
  CommonModule --> InterceptorsModule

  CustomThrottlerModule --> RedisModule

  AdminModule --> AdminAuthAuditModule
  AdminAuthAuditModule --> AuditModule

  AuditModule --> DatabaseModule
  AuditModule --> CryptoModule
  AuditModule --> RedisModule

  SessionsModule --> DatabaseModule
  SessionsModule --> RedisModule
  SessionsModule --> AuditModule

  CredentialsModule --> CryptoModule

  TotpModule --> CryptoModule
  TotpModule --> DatabaseModule

  OAuthModule --> CryptoModule
  OAuthModule --> RedisModule
  OAuthModule --> DatabaseModule

  OtpModule --> CryptoModule
  OtpModule --> MailModule

  UsersModule --> SessionsModule
  UsersModule --> CredentialsModule
  UsersModule --> DatabaseModule
  UsersModule --> CryptoModule
  UsersModule --> OtpModule
  UsersModule --> OAuthModule
  UsersModule --> TotpModule
  UsersModule --> AuditModule
  UsersModule --> MailModule

  AuthModule --> CryptoModule
  AuthModule --> MailModule
  AuthModule --> OtpModule
  AuthModule --> OAuthModule
  AuthModule --> TotpModule
  AuthModule --> UsersModule
  AuthModule --> SessionsModule
  AuthModule --> CredentialsModule
  AuthModule --> AuditModule
  AuthModule --> DatabaseModule
```

### 3.2 Module inventory (`*.module.ts`)

| Module (`path`) | Scope | Imports | Providers / Controllers | Exports |
|---|---|---|---|---|
| `AppModule` (`src/app.module.ts:35-69`) | Root | `ConfigModule`, `ScheduleModule.forRoot()`, `EventEmitterModule.forRoot()`, `CommonModule`, `DatabaseModule`, `RedisModule`, `CustomThrottlerModule`, `CookieModule`, `CustomJwtModule`, `QueueModule`, `AuditModule`, `AdminModule`, `HealthModule`, `UsersModule`, `AuthModule`, `OtpModule`, `SessionsModule` | 3 `APP_GUARD` (`CookieCsrfGuard`, `AccessTokenGuard`, `CustomThrottlerGuard`) | — |
| `ConfigModule` (`src/config/config.module.ts:10-21`) | Global (`isGlobal: true`) | `NestConfigModule.forRoot(...)` | — | — |
| `CommonModule` (`src/common/common.module.ts:11-39`) | `@Global()` | `ClsModule.forRoot({ global: true, ... })`, `AppI18nModule`, `LoggerModule`, `InterceptorsModule` | `RequestContextService`, `RolesGuard`, `APP_FILTER` (`AllExceptionFilter`), `APP_PIPE` (`CustomValidationPipe`) | `ClsModule`, `RequestContextService`, `RolesGuard`, `AppI18nModule`, `LoggerModule`, `InterceptorsModule` |
| `AppI18nModule` (`src/common/i18n/i18n.module.ts:36-57`) | Local (re-exported by `CommonModule`) | `I18nModule.forRootAsync(...)` | `CustomI18nService` | `CustomI18nService` |
| `LoggerModule` (`src/common/logger/logger.module.ts:10-32`) | Local (re-exported by `CommonModule`) | — | `APP_LOGGER_OPTIONS`, `LogFileWriter`, `AppLogger` (`TRANSIENT`) | `AppLogger` |
| `InterceptorsModule` (`src/common/interceptors/interceptors.module.ts:6-18`) | Local | — | 2 `APP_INTERCEPTOR` (`RequestIdInterceptor`, `ResponseInterceptor`) | — |
| `DatabaseModule` (`src/infrastructure/database/database.module.ts:10-25`) | Local | `ConfigModule`, `TypeOrmModule.forRootAsync(...)` | `TransactionService` | `TransactionService` |
| `RedisModule` (`src/infrastructure/redis/redis.module.ts:9-18`) | `@Global()` | — | `redisClientProvider`, `CacheService`, `AuthStateService` | `REDIS_CLIENT`, `CacheService`, `AuthStateService` |
| `CustomThrottlerModule` (`src/infrastructure/throttler/custom-throttler.module.ts:216-231`) | `@Global()` | `RedisModule`, `ThrottlerModule.forRootAsync(...)` | `RedisThrottlerStorage`, `CustomThrottlerGuard` | `ThrottlerModule`, `RedisThrottlerStorage`, `CustomThrottlerGuard` |
| `CookieModule` (`src/infrastructure/cookies/cookie.module.ts:6-13`) | `@Global()` | — | `CookieService` | `CookieService` |
| `CustomJwtModule` (`src/infrastructure/jwt/custom-jwt.module.ts:8-19`) | `@Global()` | `JwtModule.registerAsync(...)` | `CustomJwtService` | `CustomJwtService` |
| `QueueModule` (`src/infrastructure/queue/queue.module.ts:20-33`) | `@Global()` | `BullModule.forRootAsync(...)`, `registeredQueues` | `QueueHealthService` | `...registeredQueues`, `QueueHealthService` |
| `CryptoModule` (`src/infrastructure/crypto/crypto.module.ts:8-13`) | Local | `ConfigModule` | `PepperService`, `Argon2Service`, `HashingService`, `EncryptionService` | `HashingService`, `PepperService`, `EncryptionService` |
| `MailModule` (`src/infrastructure/mail/mail.module.ts:15-43`) | Local | — | `MailService`, `MailTemplatesService`, `MailProducer`, `MailProcessor`, `MAIL_PROVIDER` | `MailProducer` |
| `AuditModule` (`src/modules/audit/audit.module.ts:14-31`) | Leaf | `TypeOrmModule.forFeature([AuthAuditLogEntity])`, `DatabaseModule`, `CryptoModule`, `RedisModule` | `AuthAuditLogRepository`, `AuditMetadataSanitizer`, `AuditContextEnricher`, `AuthAuditService`, `AuthAuditListener`, `AuthAuditMaintenanceService` | `AuthAuditService`, `AuthAuditLogRepository` |
| `AdminModule` (`src/modules/admin/admin.module.ts:4-8`) | Aggregator | `AdminAuthAuditModule` | `controllers: []` | — |
| `AdminAuthAuditModule` (`src/modules/admin/auth-audit/admin-auth-audit.module.ts:6-11`) | Feature | `AuditModule` | `AdminAuthAuditController`, `AdminAuthAuditService` | — |
| `CredentialsModule` (`src/modules/credentials/credentials.module.ts:10-26`) | Leaf | `CryptoModule`, `TypeOrmModule.forFeature([UserCredentialEntity, PasswordResetTokenEntity])` | `UserCredentialRepository`, `PasswordResetTokenRepository`, `CredentialVerificationService` | `UserCredentialRepository`, `PasswordResetTokenRepository`, `CredentialVerificationService` |
| `HealthModule` (`src/modules/health/health.module.ts:6-10`) | Leaf | — | `HealthController`, `HealthService` | — |
| `OAuthModule` (`src/modules/oauth/oauth.module.ts:12-32`) | Leaf | `CryptoModule`, `RedisModule`, `DatabaseModule`, `TypeOrmModule.forFeature([UserOAuthAccountEntity])` | `UserOAuthAccountRepository`, `GoogleOidcClientService`, `OAuthStateService`, `OAuthAccountService` | All 4 providers |
| `OtpModule` (`src/modules/otp/otp.module.ts:6-12`) | Leaf | `CryptoModule`, `MailModule` | `OtpService` | `OtpService` |
| `SessionsModule` (`src/modules/sessions/sessions.module.ts:13-29`) | Feature | `TypeOrmModule.forFeature([UserSessionEntity])`, `DatabaseModule`, `RedisModule`, `AuditModule` | `SessionsController`, `SessionsService`, `SessionRepository`, `SessionRevocationWriter`, `SessionMaintenanceService` | `SessionsService` |
| `TotpModule` (`src/modules/totp/totp.module.ts:12-29`) | Leaf | `CryptoModule`, `DatabaseModule`, `TypeOrmModule.forFeature([UserTotpCredentialEntity, UserRecoveryCodeEntity])` | `UserTotpCredentialRepository`, `UserRecoveryCodeRepository`, `TotpCryptoService`, `TotpService` | `TotpService` |
| `UsersModule` (`src/modules/users/users.module.ts:19-41`) | Coupling hub | `TypeOrmModule.forFeature([UserEntity])`, `SessionsModule`, `CredentialsModule`, `DatabaseModule`, `CryptoModule`, `OtpModule`, `OAuthModule`, `TotpModule`, `AuditModule`, `MailModule` | `UsersController`, `UsersService`, `UserSecurityService`, `LegacyTwoFactorResetNotifier`, `UserRepository` | `UsersService` |
| `AuthModule` (`src/modules/auth/auth.module.ts:25-54`) | Orchestrator | `CryptoModule`, `MailModule`, `OtpModule`, `OAuthModule`, `TotpModule`, `UsersModule`, `SessionsModule`, `CredentialsModule`, `AuditModule`, `DatabaseModule` | `AuthController`, `AuthService`, `AuthSessionIssuer`, `LoginService`, `LoginChallengeService`, `OAuthAuthService`, `PasswordManagementService`, `SignupService`, `RefreshService`, `LoginAttemptService`, `AccessTokenGuard`, `CookieCsrfGuard` | `AuthService`, `CookieCsrfGuard`, `AccessTokenGuard` |

- **`forwardRef` usage:** `0` occurrences across `src/`.
- **Circular dependencies (`madge --circular`):** `0` NestJS module cycles; **`0` file-level TypeScript cycles** (2 baseline cycles resolved in PR 2 / `Phase 5b`).

---

## 4. Findings

| ID | Hypothesis | Verdict | Severity | Evidence (`path:line`) | Impact |
|---|---|---|---|---|---|
| **H1** | `users` module is a coupling hub; `UserSecurityService` mixes profile & sensitive security flows | **CONFIRMED** | **P1** | `src/modules/users/users.module.ts:20-31` (9 imports: 6 feature + 3 infra); `src/modules/users/services/user-security.service.ts:62-82` (1,082 lines, **18** deps: email change `84-270`, TOTP `271-551`, OAuth link/unlink `553-795+`); `src/modules/users/users.service.ts:30-41,98-184,254-298` (340 lines, **9** deps: mixes profile CRUD with `deleteAccount` & `setStatus(DELETED)` needing TOTP/OAuth/credentials); `src/modules/users/users.controller.ts:31-188` (14 endpoints across profile + 3 security domains) | High blast radius and test setup burden; importing `UsersModule` in `AuthModule.imports` (`src/modules/auth/auth.module.ts:31`) transitively couples auth lookups to OTP, OAuth, TOTP, Mail, and `UserSecurityService`. **Fix:** Extract `AccountSecurityModule` (`Phase 8`, gated by `Phase 7` route snapshot). |
| **H2** | Domain logic leaks into Redis infrastructure (`lua/`, `auth-state.service.ts`, `redis.constants.ts`) | **PARTIAL (Lua resolved in PR 4a)** | **P1** | `AuthStateService` (`src/infrastructure/redis/services/auth-state.service.ts:4,7,105-111`) imports `JWT_ACCESS_TTL_SECONDS`, defines `auth:at:{sid}`/`auth:revoked:{sid}`, and is exported globally via `RedisModule.providers`/`exports` (`src/infrastructure/redis/redis.module.ts:7,14,16`). **Lua scripts resolved in PR 4a (`Phase 6a`):** `loadLuaScript` accepts `baseDir = import.meta.dirname`; generic shared scripts (`lock-ttl.lua`, `reset-attempt.lua`, `*-pending-state.lua`) remain in `src/infrastructure/redis/lua/`, while domain `.lua` files moved to `src/modules/{auth,otp,totp}/lua/`. **Pre-check 4 (`redis.constants.ts`) findings:** `REDIS_CLIENT`, `CACHE`, `THROTTLER`, `QUEUE`, `LOCK` (plus `cache.constants.ts`) are generic; domain-specific entries in `REDIS_PREFIXES` (`src/infrastructure/redis/constants/redis.constants.ts:6-10`) are `LOGIN_ATTEMPT`, `SIGNUP_TOKEN`, `SIGNUP_CLAIM` (`AuthModule`-only → move to `src/modules/auth/constants/auth-redis.constants.ts`), `OTP` (`OtpModule`-only → move to `src/modules/otp/constants/otp-redis.constants.ts`), and `AUTH` (shared across `AuthModule`, `OAuthModule`, `TotpModule`, `UsersModule`, `AuditModule`, and `AuthStateService` → move to `src/common/constants/redis-namespaces.constants.ts` and widen `CacheService` / `buildRedisKey` `namespace` to `string` in **PR 4b**) | Remaining: infrastructure still exports `AuthStateService` globally and holds domain `REDIS_PREFIXES` entries (`AUTH`, `OTP`, `LOGIN_ATTEMPT`, `SIGNUP_TOKEN`, `SIGNUP_CLAIM`). **Fix:** Relocate `AuthStateService` + domain Redis prefixes in **PR 4b (`Phase 6b`)**. |
| **H3** | `auth` module is overloaded (services, facade, single controller) | **PARTIAL** | **P1** | `src/modules/auth/auth.service.ts:28-137` (**REFUTED** as bloated: 137 lines, 5 deps, pure 1-line delegation facade). **CONFIRMED** for controller & sub-services: `src/modules/auth/auth.controller.ts:47-255` (255 lines, 16 routes across 5 flows); `AuthModule.providers` (`src/modules/auth/auth.module.ts:39-51`: 8 services + `AuthService` facade + 2 guards); oversized services: `oauth-auth.service.ts` (970 lines, 15 deps), `login.service.ts` (644 lines, 14 deps), `password-management.service.ts` (431 lines, 13 deps) | Single controller mixes browser-redirect OAuth (`@SkipResponseWrap`), cookie refresh/logout, signup, login/2FA, and password flows; 600–970 line services impede focused unit testing. **Fix:** Split `AuthController` into 5 controllers + decompose `OAuthAuthService` and `LoginService` (`Phase 9`, gated by `Phase 7` route snapshot). |
| **H4** | Misplaced or empty files (`password-reset-token`, `auth-state.service.spec`, empty dirs, duplicate role enums) | **PARTIAL (mostly RESOLVED in PRs 1, 3, 4a)** | **P2** | `PasswordResetTokenEntity` & `PasswordResetTokenRepository` moved to `src/modules/credentials/` (**PR 3**); empty `health/enums` & `UserRole` alias removed (**PR 1**); `src/modules/auth/lua` populated with auth Lua scripts (**PR 4a**); remaining: `src/modules/auth/auth-state.service.spec.ts:1-5` | Only misplaced `auth-state.service.spec.ts` remains. **Remaining fix:** Move `auth-state.service.spec.ts` alongside `AuthStateService` in **PR 4b (`Phase 6b`)**. |
| **H5** | `common/` is overloaded (logger, i18n, Fastify hooks, trust-proxy, events) | **RESOLVED (PR 1 & PR 3)** | **P2** | `isTrustedProxyIp` deleted (**PR 1**); `dev-oauth-callback.hook.ts` (+ spec) moved to `src/modules/oauth/dev/` and Fastify hooks (`auth-no-store.hook.ts`, `no-store-header.ts`, `request-context.hook.ts`) consolidated under `src/common/http/` (**PR 3**). `LoggerModule`/`AppI18nModule` and `common/events/security.events.ts` remain intentionally in `common/` | Resolved in `Phase 5a` (PR 1) and `Phase 5c` (PR 3). |
| **H6** | No module boundaries enforced; deep cross-module imports | **CONFIRMED** | **P1** | Reproducible scan (Appendix §5) found **`129`** non-spec cross-module imports in `src/modules/*`, including **`3`** cross-module `helpers/` imports (`users.service.ts:18`, `user-security.service.ts:38`, `password-management.service.ts:24` → `@modules/totp/helpers/second-factor-step-up.helper.js`), **`8`** reverse `auth-provider.enum.js` imports (H13), **`8`** repository imports, and **`7`** entity imports (`UserEntity` ×6 + `AuthAuditLogEntity` ×1) | Without automated boundary checks, any module can silently reach into another module's `listeners/`, `lua/`, `helpers/`, or unexported `services/`. **Fix:** Enforce Option B path-based boundary rules (no barrels; allow exported repositories; forbid `listeners/`, `lua/`, `helpers/`, unexported services) via CI gate (`Phase 10`, Section 8). |
| **H7** | Audit reliability: in-process events can drop critical events on crash | **PARTIAL** | **P2** | **Transactional (crash-safe, committed atomically via `recordInTransaction`):** `PASSWORD_CHANGED` (`password-management.service.ts:350`), `PASSWORD_RESET_CONFIRMED` (`253`), `TOTP_DISABLED` (`user-security.service.ts:461`), `TOTP_ENABLED` (`364`), `RECOVERY_CODES_REGENERATED` (`536`), `OAUTH_UNLINKED` (`773`), `EMAIL_CHANGED` (`905`), `SESSION_REVOKED` (`sessions.service.ts:264`), `SESSIONS_REVOKED_ALL` (`305`), `LOGOUT` (`refresh.service.ts:229`), `LOGIN_SUCCESS` (`login.service.ts:370,389,541`), `SIGNUP_COMPLETED` (`signup.service.ts:235`), `ACCOUNT_DELETED`/`STATUS_CHANGED` (`users.service.ts:165,279,318`). **In-process async `EventEmitter2` (`emitPostTx` / `emitSecurityEvent` → `AuthAuditListener` `@OnEvent(..., { async: true })`, `auth-audit.listener.ts:35-110`):** `LOGIN_FAILED`/`LOGIN_LOCKED` (`login.service.ts:77,98,127,143,162,190,251,307,336,439,579`), `TOTP_VERIFICATION_FAILED`/`TOTP_LOCKED`/`RECOVERY_CODE_FAILED`/`LOCKED` (`totp.service.ts:319,361,489,500,535,547,567,578`), OAuth failures (`oauth-auth.service.ts:316-949`, `user-security.service.ts:577-730`). `REFRESH_TOKEN_REUSED` (`refresh.service.ts:108`) uses awaited `recordBestEffort`. Graceful shutdown drains `inFlight` (`auth-audit.listener.ts:112-124`), but `SIGKILL`/OOM or DB outage drops `emitPostTx`/`recordBestEffort` rows. **Dedupe gap:** `AuthAuditService.shouldDeduplicateInDb` (`auth-audit.service.ts:184-193`) only dedupes `LOGIN_FAILED`, **not** repeated `LOGIN_LOCKED` hits on an already-locked account (`login.service.ts:96-114`) | State-mutating security events (password change, 2FA disable, session revoke) are already ACID-safe; residual risk is loss of failure/lockout rows on hard crash and un-deduped `LOGIN_LOCKED` row amplification under brute force against a locked account. **Fix:** **SEPARATE BEHAVIOR-CHANGE PR** (`Phase 11A`). |
| **H8** | Redis failure policy is undocumented across flows (fail-open vs fail-closed) | **CONFIRMED** | **P1** | `AllExceptionFilter` (`src/common/filters/all-exception.filter.ts:79-80`) maps all uncaught `RedisUnavailableError` to `503 SERVICE_UNAVAILABLE`. Verified per-flow behavior: **Fail-closed (`503`):** `AccessTokenGuard` (`access-token.guard.ts:39-45`), `RedisThrottlerStorage` (`redis-throttler.storage.ts:68-78`), `LoginAttemptService` (`login-attempt.service.ts:43,55,78`), `LoginChallengeService` (`login-challenge.service.ts:34,50`), `OtpService` (`otp.service.ts:40,96`), `SignupService` (`signup.service.ts:130,167,196`), `AuthSessionIssuer.finalize` + DB compensation (`auth-session-issuer.service.ts:111-116`), `RefreshService` + DB restore (`refresh.service.ts:160-202`), `OAuthStateService` (`oauth-state.service.ts:71,92,169,191`), `TotpService` lockouts (`totp.service.ts:483,530`). **Fail-open / degraded:** `SessionRevocationWriter` (`session-revocation-writer.service.ts:21-70`: 3 retries, logs `auth.revocation_fence_failed`, relies on ≤10m JWT TTL), `TotpService.clearPendingState` (`totp.service.ts:461-472`: logs warn), `AuthAuditService.shouldDeduplicateInDb` (`auth-audit.service.ts:212-227`: local LRU fallback) | Behavior is largely consistent (security-critical paths fail closed to `503`), but undocumented in one policy table and untested as a unified matrix; Redis outage causes complete API blackout even on public endpoints due to fail-closed `RedisThrottlerStorage`. **Fix:** Document policy matrix (behavior-preserving) + evaluate any opt-in policy changes in **SEPARATE PR** (`Phase 11B`). |
| **H9** | Naming and layout drift (`dto`/`dtos`, `interceptor`/`interceptors`, `custom-*`, `admin` nesting, `config/` checks) | **RESOLVED (PR 3)** | **P2** | Flattened `src/modules/admin/auth-audit/` and renamed `dto/` → `dtos/`; moved startup/CI checks (`deployment-opt-out-check.ts`, `insecure-network-warning.ts`, `threadpool-warning.ts` + specs) into `src/config/checks/`; removed singular `src/infrastructure/redis/interceptor/` (**Fixed in PR 3**). `custom-*` symbol names retained per Q2 decision | Folder plurals, `src/config/checks/`, and `src/modules/admin/auth-audit/dtos/` are now consistent across the codebase. |
| **H11** | **NEW (`madge`):** Two file-level circular dependencies exist in `src/` | **RESOLVED (PR 2)** | **P2** | `src/common/logger/logger.service.ts:10` ↔ `src/common/logger/log-file-writer.service.ts:4` (`AppLoggerOptions`); `src/config/env.schema.ts:4` ↔ `src/config/fastify-trust-proxy.ts:3` (`isValidCidr` / `EnvConfig`) | Both were type-only cycles blocking a strict `madge --circular` zero-cycle CI gate. **Fixed in PR 2 (`Phase 5b`):** Extracted `src/common/logger/logger.types.ts` and `src/common/utils/cidr.util.ts`; `madge --circular` now reports `0` cycles. |
| **H12** | **NEW (Checklist §1.2):** Infrastructure `MailModule` imports from feature module `OtpModule` | **RESOLVED (PR 2)** | **P2** | `src/infrastructure/mail/types/mail.types.ts:3` and `src/infrastructure/mail/templates/mail-templates.service.ts:29` imported `OTPTypeEnum` from `@modules/otp/enums/otp.enum.js` | Single enum-only layer inversion (`infrastructure` → `modules`). **Fixed in PR 2 (`Phase 5b`):** Moved `OTPTypeEnum` to `src/common/enums/otp-type.enum.ts`; `0` `infrastructure`/`common`/`config` → `modules` imports remain. |
| **H13** | **NEW (Checklist §1.1):** Reverse-direction imports of `OAuthProvider` from leaf `OAuthModule` and `UsersModule` into `AuthModule` | **RESOLVED (PR 2)** | **P2** | 7 files in `src/modules/oauth/` (`oauth-provider-param.dto.ts:2`, `user-oauth-account.entity.ts:5`, `oauth.interface.ts:2`, `user-oauth-account.repository.ts:4`, `google-oidc-client.service.ts:9`, `oauth-account.service.ts:3`, `oauth-state.service.ts:10`) + `src/modules/users/services/user-security.service.ts:21` imported `OAuthProvider` from `@modules/auth/enums/auth-provider.enum.js` while `AuthModule` imports both `OAuthModule` and `UsersModule` | Enum-only inverted file dependency (`auth` ↔ `oauth`, `auth` ↔ `users`). **Fixed in PR 2 (`Phase 5b`):** Moved `OAuthProvider` to `src/modules/oauth/enums/oauth-provider.enum.ts` and removed empty `src/modules/auth/enums/`. |
| **H14** | **NEW (Open `DEP-01`):** Inert global `CacheInterceptor` runs on every HTTP request | **RESOLVED (PR 3)** | **P2** | Removed global `APP_INTERCEPTOR` registration from `src/infrastructure/redis/redis.module.ts` and deleted unreferenced `cache.interceptor.ts`, `cache.interceptor.spec.ts`, and `cache-policy.decorator.ts` (keeping `CacheService`) | Eliminated per-request reflector overhead and closed `DEP-01` (**Fixed in PR 3 / `Phase 5c`**). |
| **H15** | **NEW (Checklist §2.1 & §3.4):** `LegacyTwoFactorResetNotifier` has unbounded cron loop and performs BullMQ I/O inside a PostgreSQL transaction | **CONFIRMED** | **P1** | `src/modules/users/services/legacy-two-factor-reset-notifier.service.ts:61-67` (`for (;;)` with no `maxBatches` cap); `lines 74-131` calls `await this.mailProducer.enqueueTwoFactorNotice(...)` (`line 100`) inside `dataSource.transaction(...)` holding `FOR UPDATE OF n SKIP LOCKED` locks | Under backlog or Redis slowdown, holds PostgreSQL connections and row locks across network timeouts and can stall event loop/DB pool indefinitely. **Fix:** **SEPARATE BEHAVIOR-CHANGE PR** (`Phase 11C` — or delete entirely if legacy migration is finished; see Open Question #7). |
| **H16** | **NEW (Checklist §3.3 & `TEST-01`):** `THROTTLER_NAMES` drift, broken E2E test, and missing PG `57014` → `504` mapping | **CONFIRMED** | **P2** | `src/common/decorators/auth-throttle.decorator.ts:6-28,34,42-46` omits `'authOAuthIp'` (registered at `custom-throttler.module.ts:208`) and iterates `THROTTLER_NAMES` at runtime for `SkipThrottle`; `test/app.e2e-spec.ts:19-24` (**FIXED in PR 1**) asserted `GET /` → `'Hello World!'`; `src/common/filters/all-exception.filter.ts:78-88` maps PG `57014` (`statement_timeout` from `AuthAuditLogRepository.findAll`) to `500` instead of `504 GATEWAY_TIMEOUT` | Typo risk + runtime `SkipThrottle` metadata drift on `@AuthThrottle`, formerly broken `npm run test:e2e` (repaired in PR 1), and non-standard `500` on audit query timeout. **Fix:** `test/app.e2e-spec.ts` repaired in `Phase 5a` (PR 1); move `THROTTLER_NAMES` + PG `57014` → `504` to **SEPARATE PRs** (`Phase 11D–E`). |
| **H17** | **Bounded-context encapsulation:** IAM submodules sit flat in `src/modules/*` and register individually in `AppModule` | **CONFIRMED** | **P2** | `AppModule.imports` (`src/app.module.ts:55-61`) imports 6 IAM modules (`AuditModule`, `AdminModule`, `UsersModule`, `AuthModule`, `OtpModule`, `SessionsModule`) directly alongside `HealthModule`; all 9 IAM folders (`admin`, `audit`, `auth`, `credentials`, `oauth`, `otp`, `sessions`, `totp`, `users`) sit at top-level `src/modules/*` with no bounded-context aggregator | Clutters `AppModule` and leaves internal IAM submodules (`sessions`, `credentials`, `otp`, `totp`, `oauth`, `audit`, `account-security`, `admin`) exposed to future sibling business domains (`billing`, `projects`, etc.). **Fix:** Encapsulate all IAM submodules under `src/modules/iam/` behind `IamModule` (`exports: [AuthModule, UsersModule]`), scheduled in **`Phase 9b` (`PR 8`)** after Phase 8–9 splits and before Phase 10 boundary rules. |

---

## 5. Target structure (deltas only)

### Placement rules
1. **`src/common/`**: Cross-cutting, feature-agnostic primitives, enums shared across layers (`SystemRoleEnum`, `OTPTypeEnum`), HTTP transport hooks (`common/http/`), decorators, guards, exceptions, i18n, logger, CLS context, and neutral cross-module event contracts (`common/events/`). **Zero imports from `src/modules/*`.**
2. **`src/config/`**: Zod env validation, typed getters, and bootstrap config; startup/CI policy checks live in `src/config/checks/`. **Zero circular imports.**
3. **`src/infrastructure/`**: External adapters (PostgreSQL/TypeORM, Redis client + generic cache + generic Lua loader/primitives, BullMQ, Mail, JWT, Cookies, Crypto, Throttler). **Zero imports from `src/modules/*` and zero domain-specific Redis keys/scripts.**
4. **`src/modules/<context>/` & `src/modules/iam/<submodule>/`**: Top-level `src/modules/` holds bounded contexts (`iam/`, `health/`, and future business domains). All Identity & Access Management submodules (`auth`, `users`, `account-security`, `sessions`, `credentials`, `otp`, `totp`, `oauth`, `audit`, `admin`) live under `src/modules/iam/` behind a single aggregator `IamModule` (`src/modules/iam/iam.module.ts`) that imports every IAM submodule and re-exports **only `[AuthModule, UsersModule]`**. Each submodule owns its entities, repositories, services, controllers, DTOs (`dtos/` plural everywhere), domain `.lua` scripts (`lua/`), and co-located unit specs. **No barrel `index.ts` files.**
5. **Leaf vs orchestrator & bounded-context rule**: Inside `src/modules/iam/`, leaf submodules (`credentials`, `otp`, `totp`, `oauth`, `audit`, `sessions`, `users`) never import orchestrator submodules (`auth`, `account-security`, `admin`). Outside `src/modules/iam/`, sibling modules (`health` and future domains) never import private IAM submodules (`sessions`, `credentials`, `otp`, `totp`, `oauth`, `audit`, `account-security`, `admin`).
6. **`change-password` ownership decision:** `POST /api/v1/auth/change-password` **stays in `AuthModule`** (`PasswordAuthController` + `PasswordManagementService`) rather than moving to `AccountSecurityModule`: its public route is `/api/v1/auth/change-password` (`auth.controller.ts:191`), its response key is `response.auth.passwordChanged` (`line 193`), and it shares password hashing, `UserCredentialRepository`, `CredentialVerificationService`, session revocation, and `invalidCredentials()` directly with `confirmPasswordReset` inside `PasswordManagementService` (`password-management.service.ts:192-369`).

### Target tree (deltas only)

```text
src/
├─ common/
│  ├─ enums/
│  │  ├─ otp-type.enum.ts                      # [MOVED from modules/otp/enums/otp.enum.ts (OTPTypeEnum)]
│  │  └─ roles.enum.ts                         # [KEEP — sole role enum; delete users/enums/user-role.enum.ts]
│  ├─ http/                                    # [NEW grouping for Fastify bootstrap hooks]
│  │  ├─ auth-no-store.hook.ts                 # [MOVED from common/utils/]
│  │  ├─ no-store-header.ts                    # [MOVED from common/utils/]
│  │  └─ request-context.hook.ts               # [MOVED from common/context/]
│  ├─ logger/
│  │  └─ logger.types.ts                       # [NEW — breaks logger.service ↔ log-file-writer cycle]
│  └─ utils/
│     ├─ cidr.util.ts                          # [NEW — isValidCidr; breaks env.schema ↔ fastify-trust-proxy cycle]
│     └─ trust-proxy.ts                        # [EDIT — delete unused isTrustedProxyIp]
├─ config/
│  └─ checks/                                  # [NEW — isolates startup/CI policy checks from core config]
│     ├─ deployment-opt-out-check.ts           # [MOVED from config/]
│     ├─ insecure-network-warning.ts           # [MOVED from config/]
│     └─ threadpool-warning.ts                 # [MOVED from config/]
├─ infrastructure/
│  └─ redis/
│     ├─ lua/                                  # [GENERIC PRIMITIVES ONLY]
│     │  ├─ lua-script.ts                      # [EDIT — accept baseDir: string parameter]
│     │  ├─ pending-state.scripts.ts           # [KEEP]
│     │  ├─ claim-pending-state.lua            # [KEEP]
│     │  ├─ release-pending-state.lua          # [KEEP]
│     │  ├─ consume-pending-state.lua          # [KEEP]
│     │  ├─ lock-ttl.lua                       # [RENAMED from login-lock-ttl.lua — shared by auth & totp]
│     │  └─ reset-attempt.lua                  # [RENAMED from reset-login-attempt.lua — shared by auth & totp]
│     └─ redis.module.ts                       # [EDIT — remove AuthStateService & inert global CacheInterceptor]
└─ modules/
   ├─ health/                                  # [TOP-LEVEL NON-IAM — deleted empty health/enums/ in PR 1]
   └─ iam/                                     # [NEW BOUNDED CONTEXT — Phase 9b (PR 8)]
      ├─ iam.module.ts                         # [NEW — imports all 10 IAM submodules; exports ONLY [AuthModule, UsersModule]]
      ├─ account-security/                     # [NEW — extracted from UsersModule in Phase 8, moved under iam/ in Phase 9b]
      │  ├─ account-security.module.ts
      │  ├─ controllers/
      │  │  ├─ account-deletion.controller.ts  # DELETE /users/me
      │  │  ├─ email-change.controller.ts      # POST /users/me/email-change/{request,resend,confirm}
      │  │  ├─ two-factor-settings.controller.ts # /users/me/2fa/*
      │  │  └─ linked-accounts.controller.ts   # /users/me/oauth/*
      │  ├─ dtos/                              # [MOVED from users/dtos/ security DTOs]
      │  └─ services/
      │     ├─ account-deletion.service.ts     # [EXTRACTED from UsersService.deleteAccount; dead UsersService.setStatus deleted]
      │     ├─ email-change.service.ts         # [EXTRACTED from UserSecurityService]
      │     ├─ two-factor-settings.service.ts  # [EXTRACTED from UserSecurityService]
      │     ├─ linked-accounts.service.ts      # [EXTRACTED from UserSecurityService]
      │     └─ legacy-two-factor-reset-notifier.service.ts # [MOVED from users/services/; or deleted per Open Q#7]
      ├─ admin/                                # [FLATTENED in PR 3; moved under iam/ in Phase 9b]
      │  └─ auth-audit/
      │     └─ dtos/                           # [RENAMED from dto/ in PR 3]
      ├─ audit/                                # [MOVED under iam/ in Phase 9b]
      ├─ auth/                                 # [SPLIT in Phase 9; moved under iam/ in Phase 9b]
      │  ├─ controllers/                       # [SPLIT from auth.controller.ts (H3)]
      │  │  ├─ login.controller.ts
      │  │  ├─ session-auth.controller.ts
      │  │  ├─ signup.controller.ts
      │  │  ├─ password-auth.controller.ts     # Owns password-reset/* AND change-password
      │  │  └─ oauth-auth.controller.ts
      │  ├─ lua/                               # [POPULATED in PR 4a]
      │  │  ├─ login-attempt.lua
      │  │  ├─ claim-signup-token.lua
      │  │  └─ release-signup-token.lua
      │  └─ services/
      │     ├─ password-login.service.ts       # [SPLIT from login.service.ts]
      │     ├─ login-verification.service.ts   # [SPLIT from login.service.ts]
      │     ├─ login-session.service.ts        # [NEW shared internal login service: issueLoginSession, userAgentHash, invalidLogin]
      │     ├─ oauth-browser.service.ts        # [SPLIT from oauth-auth.service.ts]
      │     ├─ oauth-exchange.service.ts       # [SPLIT from oauth-auth.service.ts]
      │     └─ oauth-auth-shared.service.ts    # [NEW shared internal OAuth service: emitOAuthLoginFailed, userAgentHash, invalidCredentials/State]
      ├─ credentials/                          # [MOVED under iam/ in Phase 9b]
      │  ├─ entities/password-reset-token.entity.ts         # [MOVED from modules/auth/entities/ in PR 3]
      │  └─ repositories/password-reset-token.repository.ts # [MOVED from modules/auth/repositories/ in PR 3]
      ├─ oauth/                                # [MOVED under iam/ in Phase 9b]
      │  ├─ dev/dev-oauth-callback.hook.ts     # [MOVED from common/utils/ in PR 3]
      │  └─ enums/oauth-provider.enum.ts       # [MOVED from modules/auth/enums/ in PR 2]
      ├─ otp/                                  # [MOVED under iam/ in Phase 9b]
      │  └─ lua/                               # [MOVED from infrastructure/redis/lua/otp/ in PR 4a]
      │     ├─ request-otp.lua
      │     ├─ verify-otp.lua
      │     └─ rollback-request-otp.lua
      ├─ sessions/                             # [MOVED under iam/ in Phase 9b]
      │  └─ services/
      │     ├─ auth-state.service.ts           # [MOVED from infrastructure/redis/services/ in PR 4b; exported by SessionsModule]
      │     └─ auth-state.service.spec.ts      # [MOVED from modules/auth/ in PR 4b]
      ├─ totp/                                 # [MOVED under iam/ in Phase 9b]
      │  └─ lua/totp-attempt.lua               # [MOVED from infrastructure/redis/lua/ in PR 4a]
      └─ users/                                # [SLIMMED in Phase 8; moved under iam/ in Phase 9b]
         ├─ users.module.ts                    # Imports only TypeORM, DatabaseModule, SessionsModule, CredentialsModule, AuditModule
         ├─ users.controller.ts                # GET /users/me, PATCH /users/me
         └─ users.service.ts                   # Profile CRUD + find/create/recordLogin + transactional helpers (dead setStatus deleted)
```

---

## 6. Phased plan

### Phase 5 — Hygiene, Cycle Elimination, Layer Inversion Fixes & Naming Alignment
- **Goal:** Resolve H4 (partial), H5, H9, H11, H12, H13, H14, and H16 (non-behavioral) with zero runtime behavior changes.
- **Exact moves/renames/splits:**
  - [x] Delete empty directory `src/modules/health/enums/` (keep `src/modules/auth/lua/` for Phase 6) *(Done in PR 1)*.
  - [x] Delete alias `src/modules/users/enums/user-role.enum.ts` → replace `UserRole` with `SystemRoleEnum` (`@common/enums/roles.enum.js`) *(Done in PR 1)*.
  - [x] Delete unused export `isTrustedProxyIp` in `src/common/utils/trust-proxy.ts:39-41` *(Done in PR 1)*.
  - [x] Create `src/common/logger/logger.types.ts` (move `LogLevel`, `LogContext`, `AppLoggerOptions` from `logger.service.ts`) → breaks cycle H11-1 *(Done in PR 2)*.
  - [x] Create `src/common/utils/cidr.util.ts` (move `isValidCidr` from `fastify-trust-proxy.ts`) → breaks cycle H11-2 *(Done in PR 2)*.
  - [x] Move `OTPTypeEnum` from `src/modules/otp/enums/otp.enum.ts` → `src/common/enums/otp-type.enum.ts` (keep `RequestScriptStatus`/`VerifyScriptStatus` in `otp.enum.ts`) → fixes H12 *(Done in PR 2)*.
  - [x] Move `src/modules/auth/enums/auth-provider.enum.ts` → `src/modules/oauth/enums/oauth-provider.enum.ts` (and delete empty `src/modules/auth/enums/`) → fixes H13 *(Done in PR 2)*.
  - [x] Move `PasswordResetTokenEntity` and `PasswordResetTokenRepository` → `src/modules/credentials/{entities,repositories}/`; export `PasswordResetTokenRepository` from `CredentialsModule` (`TypeOrmModule.forFeature([UserCredentialEntity, PasswordResetTokenEntity])`) *(Done in PR 3)*.
  - [x] Move `dev-oauth-callback.hook.ts` (+ `.spec.ts`) → `src/modules/oauth/dev/` *(Done in PR 3)*.
  - [x] Move `auth-no-store.hook.ts` (+ `.spec.ts`), `no-store-header.ts` (+ `.spec.ts`), and `request-context.hook.ts` → `src/common/http/` *(Done in PR 3)*.
  - [x] Move `src/config/{deployment-opt-out-check,insecure-network-warning,threadpool-warning}.ts` (+ specs) → `src/config/checks/` and update `check:deploy-config` in `package.json` to `src/config/checks/deployment-opt-out-check.spec.ts` *(Done in PR 3)*.
  - [x] Flatten `src/modules/admin/auth-audit/` and rename `dto/` → `dtos/` *(Done in PR 3)*.
  - [x] Remove inert global `APP_INTERCEPTOR` from `src/infrastructure/redis/redis.module.ts` and delete `cache.interceptor.ts`, `cache.interceptor.spec.ts`, and `cache-policy.decorator.ts` (keeping `CacheService`) *(Done in PR 3)*.
  - *(Moved to Phase 11E after PR 1 pre-check)*: Adding `'authOAuthIp'` to `THROTTLER_NAMES` in `src/common/decorators/auth-throttle.decorator.ts:6-28,42-46` mutates runtime `SkipThrottle` metadata (`THROTTLER:SKIPauthOAuthIp`) across all 31 `@AuthThrottle(...)` handlers rather than being compile-time-only; deferred out of behavior-preserving Phase 5a into **Phase 11E**.
  - [x] Repair `test/app.e2e-spec.ts` (and `vitest.config.e2e.ts` with `unplugin-swc` + `./test/integration/setup.ts`, requiring PostgreSQL `_integration_test` and Redis `/15`) to boot Fastify with `api/v1` prefix and assert `GET /api/v1/health` (`HealthController.liveness()` at `health.controller.ts:13,20`) and `GET /api/v1/health/ready` → `200` (`TEST-01`) *(Done in PR 1)*.
- **Import changes required:**
  - [x] `user.entity.ts:3`, `user-profile.interface.ts:2`, `users.service.spec.ts:11`, `oauth-auth.service.spec.ts:22` → `@common/enums/roles.enum.js` *(Done in PR 1)*.
  - [x] `logger.service.ts`, `log-file-writer.service.ts`, `logger.module.ts`, `auth-audit.service.ts` → `logger.types.js`; `env.schema.ts` → `@common/utils/cidr.util.js` *(Done in PR 2)*.
  - [x] `mail.types.ts:3`, `mail-templates.service.ts:29`, `otp.service.ts:12`, `otp.service.spec.ts:8`, `signup.service.ts:21`, `auth.service.spec.ts:11`, `user-security.service.ts`, `user-security.service.spec.ts`, `test/auth-http.int-spec.ts:67` → `@common/enums/otp-type.enum.js` *(Done in PR 2)*.
  - [x] 11 files/specs in `src/modules/oauth/` (`../enums/oauth-provider.enum.js`), `auth.service.ts:6`, `oauth-auth.service.ts`, `oauth-auth.service.spec.ts`, `user-security.service.ts`, `user-security.service.spec.ts`, `users.controller.spec.ts`, `test/oauth-http.int-spec.ts:29`, `test/oauth-repositories.int-spec.ts:3` → `oauth-provider.enum.js` *(Done in PR 2)*.
  - [x] `auth.module.ts`, `credentials.module.ts`, `password-management.service.ts`, `password-management.service.spec.ts`, `test/auth-http.int-spec.ts` → `@modules/credentials/{entities,repositories}/password-reset-token.*.js` *(Done in PR 3)*.
  - [x] `src/main.ts`, `src/common/context/request-context.service.spec.ts`, `test/app.e2e-spec.ts`, & HTTP integration tests (`test/{auth-http,oauth-http,admin-auth-audit}.int-spec.ts`) → `@common/http/*.js`, `./modules/oauth/dev/dev-oauth-callback.hook.js`, `./config/checks/*.js` *(Done in PR 3)*.
  - [x] `src/modules/admin/admin.module.ts:2` & `src/modules/admin/auth-audit/*` → `./auth-audit/admin-auth-audit.module.js`, `../decorators/admin-controller.decorator.js`, `./dtos/auth-audit-record-response.dto.js` *(Done in PR 3)*.
- **Risk level & what could break:** **Low.** TypeORM entity discovery uses `dist/**/*.entity.js` (`data-source.ts`) so relocating `PasswordResetTokenEntity` requires `npm run build` before migration tests; `package.json` `check:deploy-config` path must match `src/config/checks/deployment-opt-out-check.spec.ts`.
- **Tests to run & move:** Move co-located specs with moved files (`dev-oauth-callback.hook.spec.ts`, `auth-no-store.hook.spec.ts`, `no-store-header.spec.ts`, `config/checks/*.spec.ts`, `admin/auth-audit/*.spec.ts`). Run `npm run build && npm run lint && npm test && npm run check:deploy-config && npm run test:integration && npm run test:migrations && npm run test:e2e`.
- **Acceptance criteria:** `npx madge --circular --extensions ts --ts-config tsconfig.json src` reports **0 cycles**; infra/common/config import scan of `@modules/` returns **0 matches**; `schemaDiff.upQueries === []`; all unit, integration, migration, and e2e tests pass.
- **Rollback notes:** Pure `git revert`; no DB schema or runtime contract change.
- **Behavior-preserving:** **YES**

---

### Phase 6a — Redis Lua Domain Relocation *(Done in PR 4a)*
- **Goal:** Generalize `loadLuaScript` and relocate domain `.lua` scripts out of `src/infrastructure/redis/lua/` while keeping generic pending-state and lock/reset scripts in infrastructure (H2, H4 `auth/lua`).
- **Exact moves/renames/splits:**
  - [x] Update `loadLuaScript` in `src/infrastructure/redis/lua/lua-script.ts`: add optional `baseDir = import.meta.dirname` parameter (`loadLuaScript(relativePath: string, baseDir = import.meta.dirname)`) *(Done in PR 4a)*.
  - [x] Rename generic shared scripts in `src/infrastructure/redis/lua/` *(Done in PR 4a)*:
    - `login-lock-ttl.lua` → `lock-ttl.lua`
    - `reset-login-attempt.lua` → `reset-attempt.lua`
  - [x] Move domain `.lua` scripts out of `src/infrastructure/redis/lua/` via `git mv` (100% byte-identical) and remove empty `src/infrastructure/redis/lua/otp/` *(Done in PR 4a)*:
    - `login-attempt.lua`, `claim-signup-token.lua`, `release-signup-token.lua` → `src/modules/auth/lua/`
    - `otp/{request-otp,verify-otp,rollback-request-otp}.lua` → `src/modules/otp/lua/`
    - `totp-attempt.lua` → `src/modules/totp/lua/totp-attempt.lua`
  - [x] Keep `pending-state.scripts.ts` and `{claim,release,consume}-pending-state.lua` in `src/infrastructure/redis/lua/` *(Done in PR 4a)*.
- **Import / loader changes required:**
  - [x] `LoginAttemptService` (`src/modules/auth/services/login-attempt.service.ts`) → load `'../lua/login-attempt.lua'` with `import.meta.dirname`, and `'lock-ttl.lua'` / `'reset-attempt.lua'` from `infrastructure/redis/lua/` *(Done in PR 4a)*.
  - [x] `SignupService` (`src/modules/auth/services/signup.service.ts`) → load `'../lua/claim-signup-token.lua'` and `'../lua/release-signup-token.lua'` with `import.meta.dirname` *(Done in PR 4a)*.
  - [x] `OTP_SCRIPTS` (`src/modules/otp/otp.scripts.ts` + `otp.service.spec.ts`) → load `'lua/{request,verify,rollback-request}-otp.lua'` with `import.meta.dirname` *(Done in PR 4a)*.
  - [x] `TotpService` (`src/modules/totp/services/totp.service.ts` + `totp.service.spec.ts`) → load `'../lua/totp-attempt.lua'` with `import.meta.dirname`, and `'lock-ttl.lua'` / `'reset-attempt.lua'` from `infrastructure/redis/lua/` *(Done in PR 4a)*.
- **Risk level & what could break:** **Low-Medium.** Verified `nest-cli.json` (`deleteOutDir: true`, `assets: ["**/*.lua"]`) copies all 12 `.lua` files into matching `dist/**` paths with zero stale copies.
- **Tests to run:** Full gate (`build`, `lint`, `test`, `check:deploy-config`, `test:integration`, `test:migrations`, `test:e2e`) + `dist/` `.lua` layout check.
- **Acceptance criteria:** Only the 5 generic `.lua` files remain in `src/infrastructure/redis/lua/`; `git diff -M` shows 100% similarity on all 9 renamed/moved `.lua` files; all Redis Lua integration tests (`auth-signup`, `auth-http`, `oauth-http`) pass against `dist/`.
- **Rollback notes:** Single `git revert`; script bodies and SHA1 digests are byte-identical.
- **Behavior-preserving:** **YES**

---

### Phase 6b — `AuthStateService` & Domain Redis Prefix Relocation
- **Goal:** Move `AuthStateService` (+ its misplaced spec) into `SessionsModule` and move domain-specific `REDIS_PREFIXES` entries out of `src/infrastructure/redis/constants/redis.constants.ts` (H2 + H4 `auth-state.service.spec.ts`).
- **Pre-check (do before editing in PR 4b):**
  - Verify every NestJS module and test harness that resolves `AuthStateService` today through `@Global()` `RedisModule` without directly importing `SessionsModule`:
    - Production modules: `AppModule.imports` (`src/app.module.ts:61`) and `AuthModule.imports` (`src/modules/auth/auth.module.ts:32`) already import `SessionsModule`; `SessionsModule` (`src/modules/sessions/sessions.module.ts:13-29`) will own and export `AuthStateService`. Confirm zero other feature modules inject `AuthStateService`.
    - Test modules: `test/auth-http.int-spec.ts`, `test/admin-auth-audit.int-spec.ts`, `test/oauth-http.int-spec.ts`, and `test/app.e2e-spec.ts` import `AppModule`; `src/modules/auth/auth.module.spec.ts`, `test/auth-signup.int-spec.ts`, and `test/sessions-ownership.int-spec.ts` compile `AuthModule` **without** listing `SessionsModule` directly in `Test.createTestingModule({ imports })` and call `moduleRef.get(AuthStateService)` — confirm `moduleRef.get(AuthStateService)` resolves through `AuthModule` → `SessionsModule` (or add `SessionsModule` explicitly to those test `imports` arrays).
- **Exact moves/renames/splits:**
  - Move `src/infrastructure/redis/services/auth-state.service.ts` → `src/modules/sessions/services/auth-state.service.ts` and `src/modules/auth/auth-state.service.spec.ts` → `src/modules/sessions/services/auth-state.service.spec.ts`.
  - Remove `AuthStateService` from `RedisModule.providers` and `RedisModule.exports` (`src/infrastructure/redis/redis.module.ts:7,14,16`).
  - **Explicit DI ownership:** `SessionsModule` (`src/modules/sessions/sessions.module.ts:21-28`) **provides and exports `AuthStateService`** (`exports: [SessionsService, AuthStateService]`), while `AppModule.imports` (`src/app.module.ts:61`) and `AuthModule.imports` (`src/modules/auth/auth.module.ts:32`) continue importing `SessionsModule`.
  - Relocate domain-specific `REDIS_PREFIXES` entries out of `src/infrastructure/redis/constants/redis.constants.ts` (keeping `REDIS_CLIENT`, `CACHE`, `THROTTLER`, `QUEUE`, `LOCK` in infrastructure and widening `CacheService` / `buildRedisKey` `namespace` to `string`):
    - `LOGIN_ATTEMPT`, `SIGNUP_TOKEN`, `SIGNUP_CLAIM` → `src/modules/auth/constants/auth-redis.constants.ts`
    - `OTP` → `src/modules/otp/constants/otp-redis.constants.ts`
    - `AUTH` → `src/common/constants/redis-namespaces.constants.ts` (shared by `auth`, `oauth`, `totp`, `users`, `audit`, `sessions`).
- **Import changes required:**
  - `AccessTokenGuard` (`access-token.guard.ts` + `.spec.ts`), `AuthSessionIssuer` (`auth-session-issuer.service.ts`), `RefreshService` (`refresh.service.ts`), `SessionRevocationWriter` (`session-revocation-writer.service.ts` + `.spec.ts`), and `test/{auth-http,auth-signup,sessions-ownership,admin-auth-audit}.int-spec.ts` → `@modules/sessions/services/auth-state.service.js`.
  - Callers of `REDIS_PREFIXES.{LOGIN_ATTEMPT,SIGNUP_TOKEN,SIGNUP_CLAIM,OTP,AUTH}` → import from owning domain/common constants files.
- **Risk level & what could break:** **Low-Medium.** Partial NestJS testing modules resolving `AuthStateService` without `SessionsModule` (covered by Pre-check above).
- **Tests to run & move:** Move `src/modules/auth/auth-state.service.spec.ts` → `src/modules/sessions/services/auth-state.service.spec.ts`. Run full verification gate (`build`, `lint`, `test`, `check:deploy-config`, `test:integration`, `test:migrations`, `test:e2e`).
- **Acceptance criteria:** `RedisModule` exports only `REDIS_CLIENT` and `CacheService`; `redis.constants.ts` contains zero domain prefixes; `SessionsModule` exports `AuthStateService`; all unit and integration suites pass.
- **Rollback notes:** Single `git revert`; Redis key strings (`auth:at:{sid}`, `auth:revoked:{sid}`, `login-attempt:...`, `otp:...`, `signup-token:...`, `signup-claim:...`) remain identical so live Redis state is unaffected.
- **Behavior-preserving:** **YES**

---

### Phase 7 — Route-Inventory Snapshot Test (Prerequisite for Phases 8 & 9)
- **Goal:** Establish an automated contract lock over every HTTP route and its security/response metadata **before** splitting `UsersController` (Phase 8) and `AuthController` (Phase 9), guaranteeing zero route drift, guard drop, throttle drop, or status-code regression.
- **Exact moves/renames/splits:**
  - Create `src/app.route-inventory.spec.ts` as a pure, fast unit test that **imports the controller classes directly (`AuthController`, `UsersController`, `SessionsController`, `HealthController`, `AdminAuthAuditController` — updated to the split controller arrays in Phases 8 & 9) and reads decorator metadata directly via `Reflect.getMetadata` / `Reflect.getMetadataKeys` over each controller class and `ControllerClass.prototype` methods WITHOUT bootstrapping `AppModule` or `Test.createTestingModule`** (zero DB/Redis/Queue mocks or DI container setup).
  - Snapshot a sorted table of every registered controller handler's metadata:
    - `method` (`METHOD_METADATA`), full `path` (`/${API_PREFIX}/...` joined from class + handler `PATH_METADATA`), `httpCode` (`HTTP_CODE_METADATA`), `isPublic` (`PUBLIC_KEY`), `roles` (`Roles`), controller/handler `guards` (`GUARDS_METADATA`), `authThrottle` (`AUTH_THROTTLE_KEY`), **all `THROTTLER:SKIP*` metadata keys (`Reflect.getMetadataKeys` matching `/^THROTTLER:SKIP/` on both controller class and handler)**, `responseMessage`, and `skipResponseWrap`.
- **Import changes required:** None in `src/` production code.
- **Risk level & what could break:** **Low.** Pure `Reflect` unit test; catches any accidental route, guard, or `SkipThrottle` metadata mismatch immediately during Phases 8 and 9.
- **Tests to run & move:** Run `npm run lint && npm test`.
- **Acceptance criteria:** Route inventory reads metadata directly via `Reflect` (no `AppModule` bootstrap), covers all `37` (UNVERIFIED — verify exact count on first run) mounted handlers across `AuthController`, `UsersController`, `SessionsController`, `HealthController`, and `AdminAuthAuditController`, includes `THROTTLER:SKIP*` keys, and fails CI if any route path, HTTP method, guard, role, throttle/skip-throttle metadata, or response metadata changes unintentionally.
- **Rollback notes:** Delete the test file.
- **Behavior-preserving:** **YES**

---

### Phase 8 — Split `UsersModule` → Extract `AccountSecurityModule`
- **Goal:** Break the `UsersModule` coupling hub (H1): decouple core user profile/repository access from TOTP, Email Change, OAuth Link/Unlink, and Account Deletion.
- **Resolved ownership decisions (verified against codebase):**
  - **`UsersService.setStatus` (`src/modules/users/users.service.ts:254-339`) is dead production code — DELETE in Phase 8:** Verified via repo-wide grep that `setStatus` has **`0` production callers** in `src/` and only **`2` test sites**: `src/modules/users/users.service.spec.ts:316` (`UserStatus.DELETED`) and a test-fixture setup call in `test/auth-signup.int-spec.ts:672` (`UserStatus.SUSPENDED`). **Decision: Delete `UsersService.setStatus` completely in Phase 8** rather than keeping or splitting dead code. Remove its unit test in `users.service.spec.ts:315`, replace the fixture setup in `test/auth-signup.int-spec.ts:672` with a direct `dataSource.getRepository(UserEntity).update(userId, { status: UserStatus.SUSPENDED })` update, and extract only `UsersService.deleteAccount` (`lines 98-184`) into `AccountDeletionService` inside `AccountSecurityModule`.
  - **`LegacyTwoFactorResetNotifier` home:** Move `src/modules/users/services/legacy-two-factor-reset-notifier.service.ts` (+ `.spec.ts`) into `src/modules/account-security/services/` (only referenced by `users.module.ts:16,36`, its spec, and `test/migrations.migration.int-spec.ts:14,302,307`). This removes `MailModule` from `UsersModule` unconditionally. *(If Open Question #7 approves deletion instead, remove it directly.)*
  - **`change-password` stays in `AuthModule`** (see Section 5 rule #6).
  - **`UserRepository` stays private to `UsersModule`:** `UsersService` exposes narrow transactional helpers (`updateEmailInTransaction`, `setTwoFactorEnabledInTransaction`, `markDeletedInTransaction`) for `AccountSecurityModule`.
- **Exact moves/renames/splits:**
  - Create `src/modules/account-security/account-security.module.ts` importing `UsersModule`, `SessionsModule`, `CredentialsModule`, `OtpModule`, `OAuthModule`, `TotpModule`, `AuditModule`, `DatabaseModule`, `CryptoModule`, `MailModule`; register `AccountSecurityModule` in `AppModule`.
  - Split `src/modules/users/services/user-security.service.ts` (1,082 lines, 18 deps) into 3 focused services under `src/modules/account-security/services/`:
    - `email-change.service.ts` (`requestEmailChange`, `resendEmailChange`, `confirmEmailChange`)
    - `two-factor-settings.service.ts` (`requestTotpEnrollment`, `confirmTotpEnrollment`, `disableTotp`, `getRecoveryCodesStatus`, `regenerateRecoveryCodes`)
    - `linked-accounts.service.ts` (`listLinkedAccounts`, `startOAuthLink`, `unlinkOAuthAccount`)
  - Extract `UsersService.deleteAccount` (`src/modules/users/users.service.ts:98-184`) → `src/modules/account-security/services/account-deletion.service.ts`, and delete dead `UsersService.setStatus` (`lines 254-339`).
  - Move `src/modules/users/services/legacy-two-factor-reset-notifier.service.ts` → `src/modules/account-security/services/legacy-two-factor-reset-notifier.service.ts`.
  - Split `src/modules/users/users.controller.ts` (14 routes):
    - `UsersController` (`@Controller('users')`) retains `GET /users/me`, `PATCH /users/me`.
    - New controllers in `src/modules/account-security/controllers/` retain exact URLs: `AccountDeletionController` (`@Controller('users')` → `DELETE me`), `EmailChangeController` (`@Controller('users/me/email-change')`), `TwoFactorSettingsController` (`@Controller('users/me/2fa')`), `LinkedAccountsController` (`@Controller('users/me/oauth')`).
  - Move security DTOs (`delete-account.dto.ts`, `disable-two-factor.dto.ts`, `oauth-reauthenticate.dto.ts`, `reauthenticate-totp.dto.ts`, `reauthenticate.dto.ts`, `request-email-change.dto.ts`, `verification-code.dto.ts`) from `src/modules/users/dtos/` → `src/modules/account-security/dtos/`.
  - Slim `UsersModule` (`src/modules/users/users.module.ts`): remove `OtpModule`, `OAuthModule`, `TotpModule`, `MailModule`, `CryptoModule`. Remaining imports: `TypeOrmModule.forFeature([UserEntity])`, `DatabaseModule`, `SessionsModule`, `CredentialsModule`, `AuditModule`.
- **Import changes required:**
  - `src/app.module.ts`: register `AccountSecurityModule`.
  - `test/migrations.migration.int-spec.ts:14`: update `LegacyTwoFactorResetNotifier` import path to `../src/modules/account-security/services/legacy-two-factor-reset-notifier.service.js`.
  - `src/modules/account-security/**`: call `UsersService` transactional helpers instead of `UserRepository`.
- **Risk level & what could break:** **Medium-High.** Fastify v5 route registration across `UsersController` and `AccountDeletionController` (both `@Controller('users')`, distinct methods `GET/PATCH me` vs `DELETE me` — verified by Phase 7 route-inventory snapshot); lock ordering (`lockUserSessions` before `users` row updates) and transaction boundaries must remain identical.
- **Tests to run & move:** Split `src/modules/users/services/user-security.service.spec.ts` into co-located specs under `src/modules/account-security/services/`; move `legacy-two-factor-reset-notifier.service.spec.ts`; remove the dead `setStatus` unit test from `users.service.spec.ts:315` and replace the `setStatus(SUSPENDED)` fixture call in `test/auth-signup.int-spec.ts:672` with a direct `UserEntity` repository update; update `users.controller.spec.ts`. Run Phase 7 route-inventory snapshot test + full gate (`build`, `lint`, `test`, `test:integration`, `test:migrations`).
- **Acceptance criteria:** Phase 7 route-inventory snapshot passes with **0 diff**; `UsersModule` drops `OtpModule`, `OAuthModule`, `TotpModule`, `MailModule`, `CryptoModule`; no service under `account-security/` exceeds 350 lines or 10 constructor deps; `test/auth-http.int-spec.ts` and `test/oauth-http.int-spec.ts` pass unmodified.
- **Rollback notes:** Revert PR; zero DB or API contract changes.
- **Behavior-preserving:** **YES**

---

### Phase 9 — `AuthModule` Controller & Oversized Service Decomposition
- **Goal:** Decompose `AuthController` (16 endpoints, 5 flows) and oversized `OAuthAuthService` (970 lines, 15 deps) and `LoginService` (644 lines, 14 deps) (H3).
- **Exact moves/renames/splits:**
  - Split `src/modules/auth/auth.controller.ts` into 5 focused controllers under `src/modules/auth/controllers/` (preserving exact HTTP paths, `@Public()`, `@AuthThrottle`, `@ResponseMessage`, `@SkipResponseWrap`, status codes):
    - `login.controller.ts` (`@Controller('auth')`: `POST login`, `POST login/verify`, `POST login/recovery`)
    - `session-auth.controller.ts` (`@Controller('auth')`: `POST refresh`, `POST logout`)
    - `signup.controller.ts` (`@Controller('auth/signup')`: `POST start`, `POST verify`, `POST resend`, `POST complete`)
    - `password-auth.controller.ts` (`@Controller('auth')`: `POST password-reset/{request,validate,confirm}`, `POST change-password`)
    - `oauth-auth.controller.ts` (`@Controller('auth/oauth')`: `GET :provider/authorize`, `GET :provider/callback`, `POST exchange`)
  - Split `src/modules/auth/services/login.service.ts` (644 lines, 14 deps) into:
    - `src/modules/auth/services/password-login.service.ts` (`onModuleInit`, `login`, `startLoginChallenge`, `verifyDummyPassword`, `rehashPassword`)
    - `src/modules/auth/services/login-verification.service.ts` (`verifyLogin`, `verifyLoginRecovery`, `completeChallengeLogin`, `enqueueRecoveryNoticeSafe`, `invalidChallenge`)
    - **Shared internal service:** `src/modules/auth/services/login-session.service.ts` (`LoginSessionService` — `@Injectable()`, non-exported — owns `issueLoginSession` [`login.service.ts:505-592`], `userAgentHash` [`line 641`], and `invalidLogin` [`line 634`], injected by both `PasswordLoginService` and `LoginVerificationService`)
  - Split `src/modules/auth/services/oauth-auth.service.ts` (970 lines, 15 deps) into:
    - `src/modules/auth/services/oauth-browser.service.ts` (`authorize`, `callback`, `completeLinkCallback`, `completeLoginCallback`, `resolveOrProvisionLoginUser`, `enqueueOAuthLinkedNoticeSafe`, `toCreateUserGeo`, redirect/OIDC error helpers)
    - `src/modules/auth/services/oauth-exchange.service.ts` (`exchange` + handoff claim/challenge/session issuance)
    - **Shared internal service:** `src/modules/auth/services/oauth-auth-shared.service.ts` (`OAuthAuthSharedService` — `@Injectable()`, non-exported — owns `emitOAuthLoginFailed` [`oauth-auth.service.ts:941-965`], `userAgentHash` [`line 967`], `invalidCredentials` [`line 934`], and `invalidOAuthState` [`line 927`], injected by both `OAuthBrowserService` and `OAuthExchangeService`)
  - Retain `AuthService` (`src/modules/auth/auth.service.ts`) as a thin backward-compatible facade exported by `AuthModule` (still used by `test/auth-signup.int-spec.ts`), delegating to the split services.
- **Import changes required:**
  - `src/modules/auth/auth.module.ts`: register the 5 controllers, split services, `LoginSessionService`, and `OAuthAuthSharedService` (internal providers, not exported).
  - `src/modules/auth/auth.service.ts`: delegate to `PasswordLoginService`, `LoginVerificationService`, `OAuthBrowserService`, `OAuthExchangeService`.
- **Risk level & what could break:** **Medium.** Fastify route registration across sibling `@Controller('auth')` controllers (verified by Phase 7 route-inventory snapshot); `PasswordLoginService.onModuleInit()` must remain registered as a provider so eager dummy Argon2 hash creation still runs at startup; `CookieCsrfGuard` inspects `request.url`, which is unchanged.
- **Tests to run & move:** Split `auth.controller.spec.ts`, `auth.service.login.spec.ts`, and `oauth-auth.service.spec.ts` to match split classes; keep `test/auth-http.int-spec.ts`, `test/auth-signup.int-spec.ts`, `test/oauth-http.int-spec.ts`, `test/admin-auth-audit.int-spec.ts` unmodified. Run Phase 7 route-inventory snapshot + full gate.
- **Acceptance criteria:** Phase 7 route-inventory snapshot passes with **0 diff**; no service in `src/modules/auth/` exceeds 450 lines; every controller covers a single auth flow; all integration suites pass unmodified.
- **Rollback notes:** Single `git revert`; zero DB/API impact.
- **Behavior-preserving:** **YES**

---

### Phase 9b — IAM Bounded-Context Grouping (`src/modules/iam/` & `IamModule`)
- **Goal:** Encapsulate all Identity & Access Management submodules under `src/modules/iam/` with a single `IamModule` aggregator that imports all IAM submodules and re-exports **only `[AuthModule, UsersModule]`**, keeping `HealthModule` at `src/modules/health/` (H17).
- **Why scheduled immediately after Phase 9 and before Phase 10:**
  - Phases 8 and 9 finish splitting `UsersModule` → `AccountSecurityModule` and `AuthModule` controllers/services in place first so no file is moved twice.
  - Running `Phase 9b` right before `Phase 10` lets `.dependency-cruiser.cjs` be authored once against the final `src/modules/iam/*` paths and enforce bounded-context isolation for future sibling modules.
- **Exact moves/renames/splits:**
  - Move all 10 IAM submodule directories via `git mv` into `src/modules/iam/`:
    - `src/modules/{account-security,admin,audit,auth,credentials,oauth,otp,sessions,totp,users}` → `src/modules/iam/{account-security,admin,audit,auth,credentials,oauth,otp,sessions,totp,users}`
    - Keep `src/modules/health/` at top-level `src/modules/health/`.
  - Create `src/modules/iam/iam.module.ts`:
    - `imports`: `[AuditModule, CredentialsModule, OtpModule, TotpModule, OAuthModule, SessionsModule, UsersModule, AuthModule, AccountSecurityModule, AdminModule]` (mounts all IAM controllers, event listeners, and scheduled maintenance jobs).
    - `exports`: **`[AuthModule, UsersModule]` ONLY** — exposes `AuthService`, `CookieCsrfGuard`, `AccessTokenGuard` (required by `AppModule`'s global `APP_GUARD` `useExisting` bindings in `src/app.module.ts`), and `UsersService` (public user-lookup contract for future business modules), while keeping `sessions`, `credentials`, `otp`, `totp`, `oauth`, `audit`, `account-security`, and `admin` encapsulated inside `IamModule`.
  - Update `AppModule` (`src/app.module.ts`): replace the individual IAM module imports (`AuditModule`, `AdminModule`, `UsersModule`, `AuthModule`, `AccountSecurityModule`, `OtpModule`, `SessionsModule`) with **`IamModule`** alongside `HealthModule`.
- **Import changes required:**
  - Update `@modules/<iam-sub>/*` specifiers across `src/modules/iam/**`, `src/app.module.ts`, `src/main.ts` (`./modules/iam/oauth/dev/dev-oauth-callback.hook.js`), `src/app.route-inventory.spec.ts`, and `test/**` to `@modules/iam/<iam-sub>/*`.
  - **Zero config changes required:** `tsconfig.json` (`@modules/*` → `./src/modules/*`), `data-source.ts` (`dist/**/*.entity.js`), and `nest-cli.json` (`**/*.lua`) all use recursive globs that support `src/modules/iam/**` unchanged.
- **Risk level & what could break:** **Low-Medium.** High file-count import update (~100% mechanical `git mv` + `@modules/<sub` → `@modules/iam/<sub` rewrite); verify `AppModule` `useExisting: CookieCsrfGuard` / `AccessTokenGuard` resolution through `IamModule` → `AuthModule` re-export, clean `dist/` `.lua` asset layout, and `schemaDiff.upQueries === []`.
- **Tests to run & move:** All co-located `*.spec.ts` files move with their owning `src/modules/iam/<submodule>/` folders. Run Phase 7 route-inventory snapshot + full gate (`build`, `lint`, `test`, `check:deploy-config`, `test:integration`, `test:migrations`, `test:e2e`) + `madge --circular`.
- **Acceptance criteria:** Phase 7 route-inventory snapshot passes with **0 diff** (public URLs remain `/api/v1/auth/*`, `/api/v1/users/*`, `/api/v1/sessions/*`, `/api/v1/admin/auth-audit/*`, `/api/v1/health*` — no `/iam/` URL prefix); `AppModule` business imports are strictly `[IamModule, HealthModule]`; `IamModule` exports only `[AuthModule, UsersModule]`; `schemaDiff.upQueries === []`; `0` circular dependencies.
- **Rollback notes:** Single `git revert`; zero DB schema, Redis key, or HTTP route contract changes.
- **Behavior-preserving:** **YES**

---

### Phase 10 — Module Boundary Enforcement (Option B — No Barrels + CI Gate)
- **Goal:** Eliminate cross-module imports of private `helpers/` and enforce Option B path-based boundaries (both intra-IAM and external-to-IAM) in CI without adding `index.ts` barrel files (H6, H17, Section 8).
- **Exact moves/renames/splits:**
  - **Step 1 (1-hour prerequisite spike):** Confirm `dependency-cruiser` parses `src/` cleanly under `typescript@^6.0.2` (resolving the `missing-typescript-transpiler` warning in Appendix §3 via `.dependency-cruiser.cjs`, or falling back to `oxlint` `import/no-restricted-paths` if `dependency-cruiser` is incompatible with TypeScript 6) **before** authoring the boundary ruleset.
  - **Verified inspection of `src/modules/iam/totp/helpers/second-factor-step-up.helper.ts:1-38`** (resolving the **3** cross-module `helpers/` imports in `account-deletion.service.ts`, `email-change.service.ts` / `linked-accounts.service.ts`, and `password-management.service.ts`):
    - `assertSecondFactorPresent(...)` (`lines 10-16`) **is pure** (depends only on `AppException.validationError`) → move into `src/common/decorators/validations/second-factor.decorator.ts` (next to `@ValidateSecondFactor()`).
    - `verifySecondFactorStepUp(...)` (`lines 18-38`) **is NOT pure** — it takes `totpService: TotpService` and optional TypeORM `manager?: EntityManager` and executes stateful Redis lockout checks + DB recovery-code mutations via `totpService.verifyUserTotp(params.userId, totpCode, manager)` (`line 30`) and `totpService.consumeRecoveryCode(params.userId, recoveryCode, manager)` (`lines 35-37`). Because of these domain dependencies, it **cannot** live in `src/common/` and instead moves onto `TotpService.verifySecondFactorStepUp(...)` (`src/modules/iam/totp/services/totp.service.ts`).
    - Delete `src/modules/iam/totp/helpers/second-factor-step-up.helper.ts`.
  - Keep exported repositories (`UserCredentialRepository`, `UserOAuthAccountRepository`, `PasswordResetTokenRepository`, `AuthAuditLogRepository`) explicitly permitted across intra-IAM submodule boundaries (no boilerplate pass-through wrappers), while forbidding non-IAM modules (`src/modules/(?!iam/)`) from importing any encapsulated IAM submodule (`sessions`, `credentials`, `otp`, `totp`, `oauth`, `audit`, `account-security`, `admin`).
  - Add CI boundary script `check:deps` running `madge --circular` + the Option B ruleset in a **single config file (`.dependency-cruiser.cjs`)** using an **explicit path deny-list** for unexported internals (since `dependency-cruiser` inspects file imports and cannot read NestJS `@Module({ exports })` metadata; Section 8.2).
- **Import changes required:**
  - `password-management.service.ts`, `account-deletion.service.ts`, `email-change.service.ts`, `linked-accounts.service.ts` → import `assertSecondFactorPresent` from `@common/decorators/validations/second-factor.decorator.js` and call `this.totpService.verifySecondFactorStepUp(...)`.
- **Risk level & what could break:** **Low.** Pure method relocation + static CI check; update mocks in affected unit specs to include `totpService.verifySecondFactorStepUp`.
- **Tests to run & move:** Update affected unit specs (`password-management`, `account-security` specs, `totp.service.spec.ts`); run full verification gate + `npm run check:deps`.
- **Acceptance criteria:** Zero cross-module imports of `listeners/`, `lua/`, `helpers/`, or unexported `services/`; `npm run check:deps` exits `0` in CI.
- **Rollback notes:** Revert PR; zero runtime/DB changes.
- **Behavior-preserving:** **YES**

---

### Phase 11 — Reliability & Operational Hardening (**BEHAVIOR-CHANGING — SEPARATE PRs**)
Each sub-phase is an independent PR because it changes runtime/failure behavior:

- **Phase 11A — Critical Failure Audit Durability & `LOGIN_LOCKED` Deduplication (H7):**
  - **Goal:** Prevent silent loss of high-severity failure/lockout audit events (`LOGIN_LOCKED` on initial lock, `TOTP_LOCKED`, `RECOVERY_CODE_LOCKED`, `TOTP_CREDENTIAL_MISSING`) on `SIGKILL`/DB blips, **and** close the verified dedupe gap where repeated requests against an already-locked account bypass `AuthAuditService.shouldDeduplicateInDb`.
  - **Verified dedupe gap (`src/modules/audit/services/auth-audit.service.ts:184-193`):** `shouldDeduplicateInDb` currently returns `false` for any event where `record.eventType !== AuthAuditEventType.LOGIN_FAILED`, so every repeated hit on a locked account (`src/modules/auth/services/login.service.ts:96-114`, `eventType: LOGIN_LOCKED`, `failureReason: 'identifier_locked'`) writes a fresh PostgreSQL row.
  - **Changes:**
    1. Extend `shouldDeduplicateInDb` to deduplicate repeated `LOGIN_LOCKED` events with `failureReason === 'identifier_locked'` per `(identifierHash, ipAddress, minuteBucket)` (while **never** deduplicating `failureReason === 'lockout_threshold_reached'` so the lock-triggering event is always written).
    2. Outside transactions, switch critical failure/lock-transition events (`lockout_threshold_reached`, `TOTP_CREDENTIAL_MISSING`, etc.) from fire-and-forget `emitPostTx` to awaited `recordBestEffort` (matching `RefreshService` `REFRESH_TOKEN_REUSED`) OR enqueue a BullMQ `audit` retry job on DB write failure (Open Question #6).
  - **Risk:** ~1–3 ms added latency on critical-failure responses if awaited; Redis/BullMQ dependency if queued.
  - **Tests:** Add unit/integration tests in `auth-audit.service.spec.ts` and `test/audit-repositories.int-spec.ts` proving repeated `LOGIN_LOCKED` (`identifier_locked`) hits within 60 s dedupe to 1 DB row while `lockout_threshold_reached` is never deduped.
  - **Rollback:** Revert PR; `auth_audit_logs` schema unchanged.
  - **Behavior-preserving:** **NO**

- **Phase 11B — Documented Redis Failure Policy (H8):**
  - **Goal:** Codify fail-closed vs fail-open semantics per flow in `docs/auth-plan.md` (doc-only sub-PR first), and evaluate whether `RedisThrottlerStorage` stays fail-closed (`503`) or degrades on public non-sensitive routes (separate behavior PR only if approved — Open Question #5).
  - **Risk:** Fail-open throttling exposes endpoints to brute-force during Redis outages; keeping fail-closed preserves current security posture.
  - **Tests:** Add Redis-down integration characterization test per flow class in `test/auth-http.int-spec.ts`.
  - **Rollback:** Revert PR.
  - **Behavior-preserving:** **NO** (policy doc is YES; any throttler fallback change is NO)

- **Phase 11C — `LegacyTwoFactorResetNotifier` Hardening — or Deletion per Open Q#7 (H15):**
  - **Goal:** If `LegacyTwoFactorResetNotifier` is still required, cap cron batches per tick (`MAX_BATCHES_PER_TICK`, log backlog warning) and stop holding PostgreSQL `FOR UPDATE SKIP LOCKED` locks across `MailProducer.enqueueTwoFactorNotice(...)` network calls (`legacy-two-factor-reset-notifier.service.ts:61-131`). **If Open Question #7 confirms the legacy migration is no longer needed, replace this phase with deleting `LegacyTwoFactorResetNotifier` and its spec** (keeping the historical table intact in immutable migration `1770000000004`).
  - **Risk:** If hardened, changing claim/enqueue order relies on idempotent `jobId: legacy-reset:${userId}` (`line 105`) and safe retry on partial failure. If deleted, any un-notified pre-TOTP rows in `two_factor_legacy_reset_notices` will stop receiving emails.
  - **Tests:** Update `legacy-two-factor-reset-notifier.service.spec.ts` and `test/migrations.migration.int-spec.ts` accordingly.
  - **Rollback:** Revert PR; `two_factor_legacy_reset_notices` table unchanged.
  - **Behavior-preserving:** **NO**

- **Phase 11D — PostgreSQL `statement_timeout` (`57014`) → `504 GATEWAY_TIMEOUT` Mapping (H16):**
  - **Goal:** Map `QueryFailedError` with PostgreSQL code `57014` (`query_canceled`) in `AllExceptionFilter` (`src/common/filters/all-exception.filter.ts:78-88`) to `AppException.gatewayTimeout()` (`504`) instead of `500`.
  - **Risk:** Low; improves client contract when `AUDIT_QUERY_TIMEOUT_MS` triggers on `GET /api/v1/admin/auth-audit`.
  - **Tests:** Add unit test in `all-exception.filter.spec.ts` and timeout test in `test/admin-auth-audit.int-spec.ts`.
  - **Rollback:** Revert PR.
  - **Behavior-preserving:** **NO**

- **Phase 11E — `THROTTLER_NAMES` Runtime `SkipThrottle` Sync & Compile-Time Typing (H16 — moved from PR 1 after pre-check):**
  - **Goal:** Add `'authOAuthIp'` to `THROTTLER_NAMES` in `src/common/decorators/auth-throttle.decorator.ts:6-28` and narrow `AuthThrottle(...names: ThrottlerName[])`.
  - **Why deferred from PR 1:** `THROTTLER_NAMES.map(...)` (`lines 43-45`) runs at decorator evaluation time to set `THROTTLER:SKIP<name>` metadata on all 31 `@AuthThrottle` endpoints; adding `'authOAuthIp'` shifts `authOAuthIp` skipping on 28 non-OAuth routes from `CustomThrottlerGuard.handleRequest` (`custom-throttler.guard.ts:21-29`) into `@nestjs/throttler`'s `ThrottlerGuard.canActivate` metadata check and sets explicit `THROTTLER:SKIPauthOAuthIp = false` on the 3 OAuth routes.
  - **Risk:** Low, but alters runtime guard metadata/precedence if class-level `@SkipThrottle()` is combined with `@AuthThrottle('authOAuthIp')`.
  - **Tests:** Add unit tests in `custom-throttler.guard.spec.ts` verifying `SkipThrottle` metadata and OAuth vs non-OAuth route throttling.
  - **Rollback:** Revert PR.
  - **Behavior-preserving:** **NO** (changes runtime decorator metadata & guard skip path)

---

## 7. PR order (smallest-risk first)

| Order | PR | Phase | Status | Behavior-preserving | Scope |
|---|---|---|---|---|---|
| **PR 1** | Dead `isTrustedProxyIp`, empty `health/enums/` dir, `UserRole` alias removal, `test/app.e2e-spec.ts` + `vitest.config.e2e.ts` (`THROTTLER_NAMES` deferred to Phase 11E per pre-check) | Phase 5a | **Done (`refactor/phase-5a-hygiene`)** | YES | H4 (partial), H5 (partial), H16 (`TEST-01`) |
| **PR 2** | Break 2 circular imports (`logger.types.ts`, `cidr.util.ts`) + fix `OTPTypeEnum` & `OAuthProvider` layer inversions | Phase 5b | **Done (`refactor/phase-5b-cycles-layers`)** | YES | H11, H12, H13 |
| **PR 3** | File relocations & layout normalization (`password-reset-token` → `credentials/`, hooks → `common/http/` + `oauth/dev/`, `config/checks/` + `package.json` `check:deploy-config` path update, `admin/auth-audit/dtos/`, delete inert `CacheInterceptor` & `@CachePolicy`) | Phase 5c | **Done (`refactor/phase-5c-layout`)** | YES | H4, H5, H9, H14 |
| **PR 4a** | Redis Lua loader generalization (`baseDir`), rename generic `lock-ttl.lua` / `reset-attempt.lua`, relocate domain `.lua` scripts (`auth`/`otp`/`totp`) | Phase 6a | **Done (`refactor/phase-6a-lua`)** | YES | H2 (Lua), H4 (`auth/lua`) |
| **PR 4b** | Relocate `AuthStateService` + spec → `SessionsModule` (exported) + move domain `REDIS_PREFIXES` out of `redis.constants.ts` | Phase 6b | Pending | YES | H2 (`AuthStateService` & prefixes), H4 (`auth-state.service.spec.ts`) |
| **PR 5** | Route-inventory snapshot test via direct `Reflect` metadata (method, path, guards, roles, throttles, `THROTTLER:SKIP*`, response metadata; no `AppModule` bootstrap) | Phase 7 | Pending | YES | Prerequisite gate for Phases 8–9 |
| **PR 6** | Extract `AccountSecurityModule` from `UsersModule` (split `UserSecurityService`, extract `deleteAccount`, delete dead `UsersService.setStatus`, move `LegacyTwoFactorResetNotifier`) | Phase 8 | Pending | YES | H1 |
| **PR 7** | Split `AuthController` (5 controllers, keeping `change-password` in `PasswordAuthController`) + decompose `OAuthAuthService` and `LoginService` with shared internal services (`LoginSessionService`, `OAuthAuthSharedService`) | Phase 9 | Pending | YES | H3 |
| **PR 8** | Group all IAM submodules under `src/modules/iam/` behind `IamModule` (`exports: [AuthModule, UsersModule]`) + slim `AppModule` business imports to `[IamModule, HealthModule]` | Phase 9b | Pending | YES | H17 |
| **PR 9** | 1-hour TS 6 compatibility spike + remove cross-module `helpers/` imports + add Option B explicit deny-list CI boundary gate (`check:deps` in `.dependency-cruiser.cjs`, including `IamModule` encapsulation rule) | Phase 10 | Pending | YES | H6, H17 |
| **PR 10** | Document Redis failure policy matrix in `docs/auth-plan.md` | Phase 11B (doc) | Pending | YES | H8 |
| **PR 11** | Critical failure audit durability + `LOGIN_LOCKED` deduplication | Phase 11A | Pending | **NO** | H7 |
| **PR 12** | `LegacyTwoFactorResetNotifier` batch cap & lock-free enqueue (or deletion per Open Q#7) | Phase 11C | Pending | **NO** | H15 |
| **PR 13** | PostgreSQL `statement_timeout` (`57014`) → `504 GATEWAY_TIMEOUT` mapping in `AllExceptionFilter` | Phase 11D | Pending | **NO** | H16 |
| **PR 14** | `THROTTLER_NAMES` (`authOAuthIp`) runtime `SkipThrottle` sync & compile-time typing | Phase 11E | Pending | **NO** | H16 |

---

## 8. Boundary enforcement proposal — Option B only (no barrels, design only)

### 8.1 Recommended convention (Option B — direct `.js` imports, no `index.ts` barrels)
- Keep direct ESM `nodenext` imports (matching `.agents/skills/nestjs-auth-feature/SKILL.md:19`, avoiding barrel circular-init hazards under SWC/ESM).
- **Allowed cross-module imports (`@modules/<other>/...`):**
  - Module files (`*.module.ts`)
  - Exported services (`services/*.service.ts` listed in the owning module's `exports`)
  - **Exported repositories** (`repositories/*.repository.ts` listed in the owning module's `exports`, e.g., `UserCredentialRepository`, `UserOAuthAccountRepository`, `PasswordResetTokenRepository`, `AuthAuditLogRepository`)
  - Public contracts: `dtos/`, `enums/`, `interfaces/`, `constants/`, and `entities/*.entity.ts` (for TypeORM `@ManyToOne` relations and DTO mapping)
- **Forbidden cross-module imports:**
  - `listeners/` (e.g. `AuthAuditListener`)
  - `lua/` (domain Lua scripts)
  - `helpers/` (internal helper modules)
  - **Unexported `services/`** (`AuditContextEnricher`, `AuditMetadataSanitizer`, `AuthAuditMaintenanceService`, `SessionRevocationWriter`, `SessionMaintenanceService`, `TotpCryptoService`, `LoginAttemptService`, `LoginChallengeService`, `AuthSessionIssuer`, `LoginSessionService`, `OAuthAuthSharedService`, `PasswordLoginService`, `LoginVerificationService`, `OAuthBrowserService`, `OAuthExchangeService`)
  - Unexported repositories (e.g. `UserRepository`, `SessionRepository`, `UserTotpCredentialRepository`, `UserRecoveryCodeRepository`)

### 8.2 CI check design (`madge` + `dependency-cruiser`)
1. **Cycle gate (works today with zero config):**
   - `npx madge --circular --extensions ts --ts-config tsconfig.json src` — must exit `0` (`0` circular dependencies).
2. **Layer & boundary gate (`dependency-cruiser`):**
   - **Verified runtime caveat & Phase 10 spike (Appendix §3):** Running `npx dependency-cruiser --no-config` reported `missing-typescript-transpiler` (`0 modules cruised`) against `typescript@^6.0.2` (`package.json:91`), and `--parser` is not a CLI flag in that version. Phase 10 starts with a **timeboxed 1-hour spike** confirming `dependency-cruiser` works with TypeScript 6 via `.dependency-cruiser.cjs` (or falling back to `oxlint` `import/no-restricted-paths` if incompatible) before authoring rules.
   - **Explicit path deny-list in one config file (`.dependency-cruiser.cjs`):** Because `dependency-cruiser` analyzes static file imports and **cannot inspect NestJS `@Module({ exports })` decorator metadata**, cross-module boundary enforcement is maintained as an **explicit path deny-list in a single config file (`.dependency-cruiser.cjs`)** rather than dynamic export introspection.
   - **Proposed Option B ruleset (all in `.dependency-cruiser.cjs`):**
     1. `no-circular`: zero circular dependencies in `src/`.
     2. `no-common-to-modules`: `src/common/**` must not import `src/modules/**` or `src/infrastructure/**` (allowlisting `all-exception.filter.ts` → `RedisUnavailableError`, or relocating `RedisUnavailableError` to `src/common/exceptions/`).
     3. `no-infra-to-modules`: `src/infrastructure/**` must not import `src/modules/**`.
     4. `no-iam-leaf-to-orchestrator`: `src/modules/iam/(credentials|otp|totp|oauth|audit|sessions|users)/**` must not import `src/modules/iam/(auth|account-security|admin)/**`.
     5. `no-iam-cross-submodule-internals`: explicit path deny-list forbidding `src/modules/iam/([^/]+)/**` from importing another IAM submodule's `listeners/`, `lua/`, `helpers/`, or any unexported service/repository file path listed in Section 8.1 (while permitting `*.module.ts`, exported `services/`, exported `repositories/`, `dtos/`, `enums/`, `interfaces/`, `constants/`, and `entities/`).
     6. `no-external-to-iam-internals`: non-IAM modules (`src/modules/(?!iam/)[^/]+/**`, e.g., `health` and future business contexts) may import **only** `src/modules/iam/iam.module.ts` and the public exported surfaces of `auth` (`AuthService`, `CookieCsrfGuard`, `AccessTokenGuard`, `dtos/`, `interfaces/`) and `users` (`UsersService`, `dtos/`, `interfaces/`, `enums/`, `entities/user.entity.ts`), and are forbidden from importing `src/modules/iam/(sessions|credentials|otp|totp|oauth|audit|account-security|admin)/**`.

---

## 9. Open questions

- **Q1. [DECIDED — Option B] Boundary enforcement (no barrels):** Enforce module boundaries via Option B direct `.js` path rules in `.dependency-cruiser.cjs` (Section 8), allowing exported repositories and forbidding `listeners/`, `lua/`, `helpers/`, and unexported services/repositories.
- **Q2. [DECIDED — Keep `custom-*`] `custom-*` prefix renaming (H9):** Retain `CustomJwt*`, `CustomThrottler*`, `CustomI18nService`, and `CustomValidationPipe` symbol names as-is to avoid high-churn renames with zero architectural benefit.
- **Q5. [OPEN] Redis outage policy for throttling (H8 / Phase 11B):** Confirm keeping `RedisThrottlerStorage` strictly **fail-closed (`503`)**, or specify if any non-auth read routes should fail-open when Redis is down.
- **Q6. [OPEN] Critical failure audit durability (H7 / Phase 11A):** For critical failure/lock-transition events (`lockout_threshold_reached`, `TOTP_LOCKED`, `RECOVERY_CODE_LOCKED`, `TOTP_CREDENTIAL_MISSING`), prefer **(a)** awaited `recordBestEffort` (~1–3 ms latency, zero new infra) or **(b)** BullMQ retry fallback queue on DB write failure?
- **Q7. [OPEN] Is `LegacyTwoFactorResetNotifier` still needed? (H15 / Phase 11C):** `1770000000004-AddTotpAndRecoveryCodes` migrated legacy Email-OTP 2FA users to `two_factor_legacy_reset_notices`. If no production deployment still has pending pre-TOTP users to notify (or this is a greenfield starter), confirm **deleting `LegacyTwoFactorResetNotifier` and its spec** instead of executing Phase 11C hardening (leaving historical migration `1770000000004` immutable).

---

## 10. Appendix — Reproducible read-only commands & raw findings

### 1. Module & empty-dir inventory
```powershell
Get-ChildItem -Path src -Recurse -Filter "*.module.ts" | Measure-Object
Get-ChildItem -Path src -Recurse -Directory | Where-Object { (Get-ChildItem $_.FullName -Force | Measure-Object).Count -eq 0 }
```
- **Result (baseline before PR 1):** `25` NestJS modules; `2` empty directories (`src/modules/auth/lua`, `src/modules/health/enums` — `src/modules/health/enums` deleted in PR 1; `src/modules/auth/enums` deleted after `OAuthProvider` move in PR 2).

### 2. Circular dependency check (`madge`)
```powershell
npx --yes madge --circular --extensions ts --ts-config tsconfig.json src
```
- **Result (baseline before PR 2):** Processed `324` files (`7.7s`); **`2` circular dependencies found** (both resolved in PR 2 → **`0` circular dependencies** after PR 2):
  1. `common/logger/logger.service.ts > common/logger/log-file-writer.service.ts`
  2. `config/env.schema.ts > config/fastify-trust-proxy.ts`

### 3. One-off `dependency-cruiser` check
```powershell
npx --yes dependency-cruiser src --ts-config tsconfig.json --no-config --do-not-follow node_modules --output-type err-long
```
- **Result:** Exited `0` with `0 modules, 0 dependencies cruised` and warning `missing-typescript-transpiler` (`typescript@^6.0.2` / `@swc/core@^1.16.21`). Passing `--parser swc` failed with `error: unknown option '--parser'`.

### 4. `forwardRef`, `@Inject(`, `EventEmitter2` / `.emit(`, `setStatus`, and `LegacyTwoFactorResetNotifier`
```powershell
Select-String -Path (Get-ChildItem -Path src -Recurse -Filter "*.ts") -Pattern "forwardRef"
Select-String -Path (Get-ChildItem -Path src -Recurse -Filter "*.ts" | Where-Object { $_.Name -notlike "*.spec.ts" }) -Pattern "@Inject\("
Select-String -Path (Get-ChildItem -Path src -Recurse -Filter "*.ts" | Where-Object { $_.Name -notlike "*.spec.ts" }) -Pattern "EventEmitter2|\.emit\("
Select-String -Path (Get-ChildItem -Path src,test -Recurse -Filter "*.ts") -Pattern "\bsetStatus\b"
Select-String -Path (Get-ChildItem -Path src,test -Recurse -Filter "*.ts") -Pattern "LegacyTwoFactorResetNotifier|legacy-two-factor-reset-notifier"
```
- **Results:**
  - `forwardRef`: **`0`** matches in `src/`.
  - `@Inject(` (non-spec): **`9`** sites (`INQUIRER`, `APP_LOGGER_OPTIONS`, `MAIL_PROVIDER`, `REDIS_CLIENT` ×5, `GOOGLE_OIDC_CLIENT_OPTIONS`).
  - `EventEmitter2` / `.emit(` (non-spec): **`2`** emitters (`src/modules/audit/services/auth-audit.service.ts:97,144`, `src/modules/totp/services/totp.service.ts:605`).
  - `setStatus` callers: **`2`** test sites only (`src/modules/users/users.service.spec.ts:316`, `test/auth-signup.int-spec.ts:672`), **`0`** production callers outside definition (`users.service.ts:254`).
  - `LegacyTwoFactorResetNotifier` callers: `users.module.ts:16,36`, `legacy-two-factor-reset-notifier.service.spec.ts`, and `test/migrations.migration.int-spec.ts:14,302,307`.

### 5. Reproducible cross-module & layer-violation import counts
```powershell
$files = Get-ChildItem -Path src/modules -Recurse -Filter "*.ts" | Where-Object { $_.Name -notlike "*.spec.ts" }
$cross = foreach ($f in $files) {
  $rel = $f.FullName.Replace((Get-Location).Path + "\", "").Replace("\", "/")
  $owner = $rel.Split("/")[2]
  Select-String -Path $f.FullName -Pattern "from ['""]@modules/([^/'""]+)/([^'""]+)['""]" |
    Where-Object { $_.Matches[0].Groups[1].Value -ne $owner } |
    ForEach-Object { [PSCustomObject]@{ File = $rel; Target = $_.Matches[0].Groups[1].Value; Sub = $_.Matches[0].Groups[2].Value } }
}
"TOTAL: $($cross.Count)"
"REPOS: $(($cross | Where-Object { $_.Sub -like 'repositories/*' }).Count)"
"ENTITIES: $(($cross | Where-Object { $_.Sub -like 'entities/*' }).Count)"
"HELPERS: $(($cross | Where-Object { $_.Sub -like 'helpers/*' }).Count)"
"AUTH_PROVIDER: $(($cross | Where-Object { $_.Sub -eq 'enums/auth-provider.enum.js' }).Count)"
Select-String -Path (Get-ChildItem -Path src/infrastructure,src/common,src/config -Recurse -Filter "*.ts" | Where-Object { $_.Name -notlike "*.spec.ts" }) -Pattern "@modules/|/modules/"
```
- **Results:**
  - Total non-spec cross-module imports in `src/modules/*`: **`129`**
  - Direct cross-module `repositories/` imports: **`8`** (`AuthAuditLogRepository` ×1, `UserCredentialRepository` ×5, `UserOAuthAccountRepository` ×2)
  - Direct cross-module `entities/` imports: **`7`** (`UserEntity` ×6 for TypeORM FKs, `AuthAuditLogEntity` ×1 in admin DTO)
  - Direct cross-module `helpers/` imports: **`3`** (`@modules/totp/helpers/second-factor-step-up.helper.js` in `users.service.ts:18`, `user-security.service.ts:38`, `password-management.service.ts:24`)
  - Reverse imports into `@modules/auth/enums/auth-provider.enum.js`: **`8`** (`7` in `oauth`, `1` in `users`)
  - Infrastructure → feature imports: **`2`** (`src/infrastructure/mail/types/mail.types.ts:3`, `src/infrastructure/mail/templates/mail-templates.service.ts:29` → `OTPTypeEnum`)

### 6. Integration test counts (declaration count vs runtime execution)
```powershell
foreach ($f in @("test/auth-http.int-spec.ts","test/auth-signup.int-spec.ts","test/oauth-http.int-spec.ts","test/admin-auth-audit.int-spec.ts")) {
  "{0}: {1} declarations" -f $f, (Select-String -Path $f -Pattern "^\s*(it|test)(\.each)?\(").Count
}
npm run test:integration
```
- **Declaration counts:** `test/auth-http.int-spec.ts` (`57`), `test/auth-signup.int-spec.ts` (`17`, includes `it.each` ×4), `test/oauth-http.int-spec.ts` (`4`), `test/admin-auth-audit.int-spec.ts` (`4`).
- **Runtime Vitest counts (from `npm run test:integration`):** `auth-http.int-spec.ts` (`58` — UNVERIFIED in this turn; verified in prior session run), `auth-signup.int-spec.ts` (`20`), `oauth-http.int-spec.ts` (`4`), `admin-auth-audit.int-spec.ts` (`4`).

### 7. Exact total line counts & constructor dependencies of top services and controllers
```powershell
$files = @(
  "src/modules/users/services/user-security.service.ts",
  "src/modules/auth/services/oauth-auth.service.ts",
  "src/modules/totp/services/totp.service.ts",
  "src/modules/auth/services/login.service.ts",
  "src/modules/auth/services/password-management.service.ts",
  "src/modules/sessions/sessions.service.ts",
  "src/modules/users/users.service.ts",
  "src/modules/auth/services/signup.service.ts",
  "src/modules/auth/auth.controller.ts",
  "src/modules/auth/services/refresh.service.ts",
  "src/modules/users/users.controller.ts",
  "src/modules/auth/auth.service.ts"
)
$files | ForEach-Object { "{0,5}  {1}" -f (Get-Content $_).Length, $_ }
```

| Total Lines | Constructor Deps | File |
|---:|---:|---|
| 1,082 | 18 | `src/modules/users/services/user-security.service.ts` |
| 970 | 15 | `src/modules/auth/services/oauth-auth.service.ts` |
| 687 | UNVERIFIED | `src/modules/totp/services/totp.service.ts` |
| 644 | 14 | `src/modules/auth/services/login.service.ts` |
| 431 | 13 | `src/modules/auth/services/password-management.service.ts` |
| 352 | UNVERIFIED | `src/modules/sessions/sessions.service.ts` |
| 340 | 9 | `src/modules/users/users.service.ts` |
| 306 | 11 | `src/modules/auth/services/signup.service.ts` |
| 255 | 1 | `src/modules/auth/auth.controller.ts` |
| 255 | 11 | `src/modules/auth/services/refresh.service.ts` |
| 188 | 3 | `src/modules/users/users.controller.ts` |
| 137 | 5 | `src/modules/auth/auth.service.ts` |
