# TOTP Two-Factor Authentication (2FA) Refactoring Plan

**Status:** Approved Architecture — Revised after second review  
**Target Stack:** NestJS v12 (`@nestjs/platform-fastify`), TypeORM + PostgreSQL, ioredis + Lua scripts, BullMQ, Zod, Vitest, Node.js `v24.20.0` (ESM `nodenext`, TypeScript `6.0.2`)

---

## 1. Executive Summary

This document defines the refactoring plan to replace the existing Email-OTP 2FA mechanism with a **TOTP-only (RFC 6238 Time-Based One-Time Password)** Two-Factor Authentication architecture and single-use **Recovery Codes** in `nest-auth-starter`.

Under the approved **TOTP-only 2FA** design:

- **Email-OTP 2FA is completely removed:** `OTPTypeEnum.LOGIN_OTP`, `OTPTypeEnum.ENABLE_2FA`, `OTPTypeEnum.DISABLE_2FA`, their mail templates/i18n keys, the login resend endpoint (`AuthController.resendLogin`), and `UserSecurityService`'s 2FA dependency on `OtpService` are retired.
- **Email OTP remains strictly for non-2FA flows:** `OtpModule` continues serving account signup (`CONFIRM_EMAIL`), password reset (`RESET_PASSWORD`), and email change (`UPDATE_EMAIL`).
- **TOTP lives in a dedicated `TotpModule` (`src/modules/totp/`):** Parallel to `OtpModule` and `CredentialsModule`, keeping `AuthModule` and `UsersModule` decoupled without circular dependencies, using **`otpauth`** and **`qrcode`**.
- **Symmetric encryption (`EncryptionService`, AES-256-GCM with versioned keys and lazy re-encryption)** is added to `CryptoModule` to protect TOTP secrets at rest with `userId`-bound AAD.
- **Sessions are never issued before second-factor completion:** `LoginService` issues a short-lived, `userAgentHash`-bound challenge and invokes `AuthSessionIssuer` only after TOTP or recovery-code verification succeeds. The accepted TOTP step (or consumed recovery code) is committed **in the same DB transaction** as the session row.
- **Fail-closed login:** If `users.two_factor_enabled = true` but no `user_totp_credentials` row exists, login is rejected with the generic `401` (without incrementing password attempt counters). It never falls back to password-only.
- **Single-deploy cutover:** The users 2FA endpoints, the login refactor, Email-OTP 2FA removal, soft-delete cleanup, and the irreversible `ResetLegacyEmailOtpTwoFactor` data migration ship together in **Stage 4** (one PR with ordered buildable commits, deployed stop-then-start).
- **Security notification emails:** Bilingual (`en`/`ar`) notification-only emails are enqueued via `MailModule` when 2FA is enabled, disabled, when a recovery code is used (with `remainingCodesCount` and a low-code warning when `remainingCodesCount <= 2`), and once for users whose legacy Email-OTP 2FA was reset (`legacy_reset`, deduplicated with `jobId = legacy-reset:{userId}`).

---

## 2. Current Architecture Analysis

### 2.1 Module Topology & Composition Root

`AppModule` (`src/app.module.ts`) composes configuration, common cross-cutting concerns, infrastructure, and feature modules, and explicitly owns all three global guards in strict order:

1. `CookieCsrfGuard` (`src/modules/auth/guards/cookie-csrf.guard.ts`) — enforces allowlisted `Origin` on cookie-carrying or cookie-setting mutations (`POST /auth/login`, `/auth/login/verify`, `/auth/signup/verify`, `/auth/refresh`, and any request carrying refresh/signup cookies).
2. `AccessTokenGuard` (`src/modules/auth/guards/access-token.guard.ts`) — skips `@Public()` routes, verifies RS256 Bearer JWTs via `CustomJwtService`, validates active JTI and revocation fence via `AuthStateService.getSnapshot(payload.sid)`, and populates `request.user` (`AuthenticatedUser`: `userId`, `sessionId`, `role`).
3. `CustomThrottlerGuard` (`src/common/guards/custom-throttler.guard.ts`) — applies only the named buckets declared via `@AuthThrottle(...)` (using `AUTH_THROTTLE_KEY` metadata and `@SkipThrottle`) or `short`/`default` on undecorated routes.

Other application-wide behaviors registered in `src/main.ts` and `src/common/`:
- Global API prefix `api/v1` (`API_PREFIX` in `src/common/constants/api.constants.ts`).
- `installAuthNoStoreHook` (`src/common/utils/auth-no-store.hook.ts`) forces `Cache-Control: no-store` on `/api/v1/auth/*`, `/api/v1/sessions/*`, and `/api/v1/users/*`.
- `ResponseInterceptor` (`src/common/interceptors/response.interceptor.ts`) wraps responses into `ApiSuccessResponse<T>` with localized i18n messages via `@ResponseMessage(...)` or `ResponseMessageResult`.
- `AllExceptionFilter` (`src/common/filters/all-exception.filter.ts`) maps `AppException`, `HttpException`, and `RedisUnavailableError` to `ApiErrorResponse` with `ErrorCode` (`src/common/exceptions/error-code.enum.ts`) and localized `src/i18n/{en,ar}/error.json` messages.
- `CustomValidationPipe` (`src/common/pipes/custom-validation.pipe.ts`) enforces `whitelist: true`, `forbidNonWhitelisted: true`, and `transform: true`.
- `AppLogger` (`src/common/logger/logger.service.ts`) performs structured JSON logging with recursive key/string redaction (`token`, `hash`, `secret`, `password`, `cookie`, `authorization`, `pepper`, `otp`, `otpcode`, `verificationcode`, `apikey`, `privatekey`, `secretkey`, JWT patterns, and `Bearer` headers).

### 2.2 Infrastructure & Persistence

- **Database (`src/infrastructure/database/`):** `DatabaseModule` + `TransactionService.runInTransaction`, `BaseRepository<T>`, `AbstractEntity` (UUID `id`, `createdAt`, `updatedAt`), `AbstractCreatedEntity` (UUID `id`, `createdAt`), and `enumCheck(column, enumObj)`. Migrations live in `src/infrastructure/database/migrations/` (`synchronize: false`, `migrationsRun: false`), verified by `test/migrations.migration.int-spec.ts`. Existing migrations: `1769999999999-InitialAuthSchema` (irreversible `down()` that throws), `1770000000000-AddSessionRefreshRotationFields`, `1770000000001-DropUnusedAuthColumns`, `1770000000002-AddEmailChangedSessionRevokeReason`.
- **Crypto (`src/infrastructure/crypto/`):**
  - `PepperService` (`src/infrastructure/crypto/services/pepper.service.ts`) computes versioned HMAC-SHA256 digests separated by `HashPurpose` (`PASSWORD`, `REFRESH_TOKEN`, `RESET_TOKEN`, `SIGNUP_TOKEN`, `LOGIN_CHALLENGE`, `EMAIL_CHANGE`, `TWO_FACTOR_ENROLLMENT`, `OTP`, `LOGIN_IDENTIFIER`) using `HMAC_PEPPERS` and `HMAC_PEPPER_CURRENT`.
  - `Argon2Service` (`src/infrastructure/crypto/services/argon2.service.ts`) hashes/verifies with Argon2id behind a bounded concurrency semaphore (`ARGON2_MAX_CONCURRENCY`, `ARGON2_QUEUE_TIMEOUT_MS`).
  - `HashingService` (`src/infrastructure/crypto/services/hashing.service.ts`) computes `Argon2id(HMAC-SHA256(pepper, "password:" + plain))`.
  - **Gap:** There is currently **no reversible symmetric encryption service** (AES-256-GCM) in `CryptoModule`, which TOTP requires because the server must decrypt the shared secret to compute RFC 6238 codes.
- **Redis (`src/infrastructure/redis/`):**
  - `CacheService` (`src/infrastructure/redis/services/cache.service.ts`) wraps `ioredis` JSON read/write and `runScript` (`EVALSHA` with `EVAL` fallback).
  - `AuthStateService` (`src/infrastructure/redis/services/auth-state.service.ts`) manages `auth:at:{sid}` (active JTI) and `auth:revoked:{sid}` (revocation fence TTL = `JWT_ACCESS_TTL_SECONDS + 60`).
  - `PENDING_STATE_SCRIPTS` (`src/infrastructure/redis/lua/pending-state.scripts.ts`) provides shared atomic `claim`, `release`, and `consume` Lua scripts (`claim-pending-state.lua`, `release-pending-state.lua`, `consume-pending-state.lua`).
  - `LoginAttemptService` (`src/modules/auth/services/login-attempt.service.ts`) implements per-identifier failure counting and progressive locks with parameterized Lua scripts (`login-attempt.lua`, `login-lock-ttl.lua`, `reset-login-attempt.lua`).
- **Throttling (`src/infrastructure/throttler/custom-throttler.module.ts`):** Uses `RedisThrottlerStorage` with centralized named profiles configured via `env.schema.ts` (`ipTracker`, `identifierTracker`, `challengeIdentifierTracker`, `resetTokenIdentifierTracker`, `userIdentifierTracker`).
- **Mail (`src/infrastructure/mail/`):** `MailProducer`, `MailProcessor`, `MailService`, and `MailTemplatesService` enqueue and render bilingual (`en`/`ar`) BullMQ mail jobs (`SEND_OTP`, `SEND_ACCOUNT_EXISTS`, `SEND_PASSWORD_RESET`, `SEND_EMAIL_CHANGED_NOTICE`).
- **Configuration (`src/config/env.schema.ts`):** Validates environment variables via Zod (`EnvSchema`, `validateCrossFields`, `EnvConfig`).

### 2.3 Feature Modules & Current Data Model

| Module | Key Files | Responsibilities |
|---|---|---|
| `AuthModule` | `auth.controller.ts`, `auth.service.ts`, `login.service.ts`, `login-challenge.service.ts`, `login-attempt.service.ts`, `auth-session-issuer.service.ts`, `signup.service.ts`, `refresh.service.ts`, `password-management.service.ts` | Signup, password login, 2FA login challenge/verify/resend, refresh rotation/reuse detection, password reset & change, session issuance (`AuthSessionIssuer`). |
| `CredentialsModule` | `user-credential.entity.ts`, `user-credential.repository.ts`, `credential-verification.service.ts` | Owns `user_credentials` table and shared password verification (`CredentialVerificationService.verifyPassword`), imported by both `AuthModule` and `UsersModule`. |
| `UsersModule` | `users.controller.ts`, `users.service.ts`, `user-security.service.ts`, `user.entity.ts`, `user.repository.ts` | Owns `users` table, profile read/update, transactional **soft** deletion (`UsersService.deleteAccount` sets `status = 'deleted'` + `deleted_at` and revokes sessions with `ACCOUNT_DELETED`; the `users` row is never physically deleted), `UsersService.setStatus`, email-change flow, and current Email-OTP 2FA enable/disable endpoints. |
| `OtpModule` | `otp.service.ts`, `otp.scripts.ts`, `otp.enum.ts` | Scoped and unscoped 6-digit email OTP generation, HMAC hashing, Redis retry/cooldown/lock scripts, and `MailProducer` dispatch. |
| `SessionsModule` | `sessions.controller.ts`, `sessions.service.ts`, `user-session.entity.ts`, `session-revocation-writer.service.ts`, `session-maintenance.service.ts` | Owns `user_sessions` table, DB-first session revocation + Redis fencing (`SessionRevocationWriter`), active session listing, and expired cleanup. |

Existing relevant columns in `users` (`src/modules/users/entities/user.entity.ts`):
- `id` (`uuid` PK), `email` (`text`, unique `users_email_uq`), `email_verified_at` (`timestamptz`), `two_factor_enabled` (`boolean`, default `false`), `status` (`active | suspended | deleted`), `role` (`super_admin | admin | user`), `deleted_at` (`timestamptz`).

---

## 3. Existing OTP Flow & Items Retired

### 3.1 Existing Email-OTP 2FA Flow (Being Replaced)

Currently:
- **Login (`LoginService`):** When `user.twoFactorEnabled === true`, `LoginService.startLoginChallenge` creates a Redis challenge via `LoginChallengeService.create(user.id, userAgentHash)` and dispatches `OTPTypeEnum.LOGIN_OTP` via `OtpService.requestOTP`. `POST /auth/login/verify` claims the challenge, calls `OtpService.verifyOTP`, consumes the challenge, and then issues a session via `LoginService.issueLoginSession` → `AuthSessionIssuer`. `AuthController.resendLogin` resends `LOGIN_OTP`.
- **Enrollment & Disable (`UsersController` / `UserSecurityService`):**
  - Enable request (`ReauthenticateDto`) → stages `{ operationId }` in Redis (keyed with `HashPurpose.TWO_FACTOR_ENROLLMENT`) and sends `OTPTypeEnum.ENABLE_2FA`.
  - Enable confirm (`VerificationCodeDto`) → verifies `ENABLE_2FA` OTP and sets `users.two_factor_enabled = true`.
  - Disable (`ReauthenticateDto`) → verifies password only and sets `users.two_factor_enabled = false`.

### 3.2 Why TOTP Cannot Reuse `OtpService` & What Is Removed

`OtpService` generates random server-side 6-digit codes, hashes them one-way with `PepperService`, delivers them via `MailProducer`, and manages resend cooldowns. TOTP derives time-step codes from a persistent shared secret stored encrypted in PostgreSQL, requires no email delivery or resend flow, and requires time-step replay prevention plus single-use recovery codes.

**Email-OTP 2FA artifacts retired in Stage 4:**
- `OTPTypeEnum.LOGIN_OTP`, `OTPTypeEnum.ENABLE_2FA`, and `OTPTypeEnum.DISABLE_2FA` (no callers) from `src/modules/otp/enums/otp.enum.ts` (keeping `CONFIRM_EMAIL`, `RESET_PASSWORD`, `UPDATE_EMAIL`, etc.).
- `mail.OTP.LoginOtp`, `mail.OTP.Enable2FA`, and `mail.OTP.Disable2FA` from `src/i18n/en/mail.json` and `src/i18n/ar/mail.json`.
- The login resend endpoint: `AuthController.resendLogin` (`login/resend` route), `AuthService.resendLogin`, `LoginService.resendLogin`, `ResendLoginDto` (`src/modules/auth/dtos/login-challenge.dto.ts`), and `response.auth.loginResent` (`src/i18n/{en,ar}/response.json`).
- The legacy `two-factor` settings routes on `UsersController` (`me/two-factor/enable/request`, `me/two-factor/enable/confirm`, `me/two-factor/disable`) and `response.users.twoFactorEnableRequested` — replaced by `/users/me/2fa/*`.
- `UserSecurityService.requestTwoFactorEnable`, `confirmTwoFactorEnable`, and the Email-OTP `disableTwoFactor` (2FA operations move to TOTP-backed methods; `UserSecurityService` retains `OtpService` solely for `UPDATE_EMAIL` email-change verification).

---

## 4. Proposed TOTP Architecture

### 4.1 High-Level Module Boundaries

```mermaid
flowchart TB
  App["AppModule (APP_GUARD: CookieCsrfGuard -> AccessTokenGuard -> CustomThrottlerGuard)"]
  Users["UsersModule (Profile, Soft Delete + 2FA Cleanup, Email Change, 2FA Settings, Legacy Reset Notifier)"]
  Auth["AuthModule (Login, Verify, Recovery, Refresh, Signup, Reset)"]
  Totp["TotpModule [NEW] (TOTP Crypto, Enrollment, Verify, Recovery Codes, Attempt Counters)"]
  Creds["CredentialsModule (UserCredentialEntity, CredentialVerificationService)"]
  Otp["OtpModule (Email OTP ONLY: Signup, Password Reset, Email Change)"]
  Crypto["CryptoModule (+ EncryptionService AES-256-GCM)"]
  Redis["RedisModule (CacheService, AuthStateService, PENDING_STATE_SCRIPTS)"]
  Mail["MailModule (+ SEND_TWO_FACTOR_NOTICE)"]
  Sessions["SessionsModule (UserSessionEntity, SessionRevocationWriter)"]

  App --> Users
  App --> Auth
  Users --> Totp
  Users --> Creds
  Users --> Otp
  Users --> Mail
  Users --> Sessions
  Auth --> Totp
  Auth --> Creds
  Auth --> Otp
  Auth --> Users
  Auth --> Mail
  Auth --> Sessions
  Totp --> Crypto
  Totp --> Redis
  Creds --> Crypto
  Otp --> Crypto
  Otp --> Mail
```

`TotpModule` has no dependency on `MailModule`: callers (`UserSecurityService`, `LoginService`, `LegacyTwoFactorResetNotifier`) enqueue notices after their transactions commit.

### 4.2 Component Responsibilities

1. **`CryptoModule` (`src/infrastructure/crypto/`):**
   - Add `EncryptionService` (`src/infrastructure/crypto/services/encryption.service.ts`) implementing AES-256-GCM authenticated encryption with versioned 32-byte keys (`TOTP_ENCRYPTION_KEYS`, `TOTP_ENCRYPTION_KEY_CURRENT`), `userId`-bound AAD, and `needsReencryption(keyVersion)` (mirroring `PepperService.needsRehash`).
   - In `HashPurpose` (`src/infrastructure/crypto/types/hashed-data.types.ts`): **rename** the existing `TWO_FACTOR_ENROLLMENT` member to `TOTP_STATE` (value `'totp_state'`) for TOTP Redis keys, and add `RECOVERY_CODE = 'recovery_code'`.

2. **`TotpModule` (`src/modules/totp/`):**
   - `TotpCryptoService`: wraps **`otpauth`** (`TOTP`, `Secret`) and **`qrcode`** (`toDataURL`) to generate 160-bit (20-byte) Base32 secrets, build `otpauth://totp/{issuer}:{label}?...` URIs (standard RFC 6238: SHA1, 6-digit codes, 30-second period), render PNG QR data URLs, and verify codes using a **single captured timestamp `now = Date.now()` per verification**: pass `timestamp: now` to `totp.validate({ token, window, timestamp: now })` and compute `currentStep = Math.floor(now / 1000 / 30)` from that exact `now`, returning `matchedStep = currentStep + delta` so step computation can never straddle a 30-second boundary.
   - `UserTotpCredentialEntity` (`user_totp_credentials`) & `UserTotpCredentialRepository`: stores `encryptedSecret`, `keyVersion`, and `lastUsedStep`.
   - `UserRecoveryCodeEntity` (`user_recovery_codes`) & `UserRecoveryCodeRepository`: stores one row per single-use recovery code (`codeHash` + `pepperVersion`, `usedAt`).
   - `TotpService` public API (all DB-writing methods take the caller's `EntityManager`):

     | Method | Responsibility |
     |---|---|
     | `startEnrollment(userId, accountLabel)` | Generate + encrypt secret, overwrite pending state `auth:{<totpStateDigest>}:totp-setup-state` (TTL `TOTP_SETUP_TTL_SECONDS`), clear any stale claim, return `{ secret, otpauthUri, qrCodeDataUrl, expiresAt }`. |
     | `claimPendingEnrollment(userId)` / `releasePendingEnrollment(userId, claim)` / `consumePendingEnrollment(userId, claim)` | Atomic pending-state lifecycle via `PENDING_STATE_SCRIPTS`. |
     | `verifyPendingCode(userId, claim, code)` | Decrypt pending secret and verify the initial code (guarded by the per-user TOTP attempt counter) using a single `now` timestamp; returns `matchedStep`. No DB write. |
     | `persistEnrollment(userId, pendingSecret, matchedStep, em)` | Insert `user_totp_credentials` (`last_used_step = matchedStep`), replace recovery codes, return plaintext codes once. |
     | `hasActiveCredential(userId)` | Used by the fail-closed login check. |
     | `verifyUserTotp(userId, code, em)` | Per-user TOTP lock check → decrypt → verify at single `now` → check `matchedStep`: if `matchedStep === existing.lastUsedStep` (replay of the already-accepted step), return `OTP_INVALID` **without** incrementing TOTP failures; if invalid code (`null`) or older-step replay (`matchedStep < existing.lastUsedStep`), increment TOTP failure counter and return `OTP_INVALID`; otherwise `updateLastUsedStepIfNewer` (+ lazy re-encryption) inside the caller's transaction and clear the failure counter. |
     | `consumeRecoveryCode(userId, code, em)` | Per-user **recovery** lock check (separate key) → normalize → hash → atomic single-use consume inside the caller's transaction; returns `remainingCodesCount`. |
     | `countRemainingRecoveryCodes(userId)` / `regenerateRecoveryCodes(userId, em)` | Status and replacement of recovery codes. |
     | `removeAllForUser(userId, em)` | Delete `user_totp_credentials` and `user_recovery_codes` rows (disable and soft delete). |
     | `clearPendingState(userId)` | Best-effort post-commit cleanup of pending setup and claim keys. |

3. **`UsersModule` (`src/modules/users/`):**
   - Exposes `/users/me/2fa/*` endpoints on `UsersController`, orchestrated by `UserSecurityService` (password reauthentication via `CredentialVerificationService`, transactions via `TransactionService`, TOTP operations via `TotpService`, post-commit session revocation on disable, and bilingual notice dispatch via `MailProducer`).
   - `UsersService.deleteAccount` (and the `UsersService.setStatus` deleted path) explicitly removes TOTP and recovery-code rows inside the soft-delete transaction (see Section 9.9).
   - `LegacyTwoFactorResetNotifier` (`src/modules/users/services/legacy-two-factor-reset-notifier.service.ts`) drains the one-off notice table written by `ResetLegacyEmailOtpTwoFactor` (see Sections 6.1 and 9.9), enqueueing idempotently with BullMQ `jobId = legacy-reset:{userId}`.
   - `UserProfile` (`GET /users/me`) continues exposing `twoFactorEnabled` only.

4. **`AuthModule` (`src/modules/auth/`):**
   - `LoginService` branches on `user.twoFactorEnabled` after password/active/verified checks, applies the fail-closed credential check (without incrementing password attempt counters), issues a `LoginChallengeService` challenge (existing state `{ userId, userAgentHash, issuedAt }`, unchanged), and verifies either TOTP (`POST /auth/login/verify`) or a recovery code (`POST /auth/login/recovery`).
   - Reuses `AuthSessionIssuer.createSessionWithin` and `AuthSessionIssuer.finalize` unchanged — no duplicated token or cookie logic. The challenge is consumed in `finalize`'s `beforeActivation` hook (see Section 9.8).

5. **`MailModule` (`src/infrastructure/mail/`):**
   - Adds `MailJobName.SEND_TWO_FACTOR_NOTICE` (supporting optional BullMQ `jobId` deduplication in `MailProducer`) for four bilingual (`en`/`ar`) notification-only variants (never contains secrets or codes):
     1. `enabled` — 2FA enabled.
     2. `disabled` — 2FA disabled.
     3. `recovery_used` — recovery code used; includes `remainingCodesCount` and a low-codes warning when `remainingCodesCount <= 2`.
     4. `legacy_reset` — one-off notice that legacy Email-OTP 2FA was turned off by the migration and the user should enable TOTP.

---

## 5. Architecture Decisions and Justifications

| # | Decision | Choice | Alternatives Considered | Justification |
|---|---|---|---|---|
| 1 | **TOTP-only 2FA (no coexistence)** | Replace Email-OTP 2FA completely; keep `OtpModule` for signup, reset, and email change | Dual-method support (per-user method column) | Eliminates email-channel downgrade/phishing risk on 2FA, removes dual-branch complexity from `LoginService`, `UsersController`, and `OtpModule`, and keeps `users.two_factor_enabled` as the single 2FA flag. |
| 2 | **Module placement** | Dedicated `TotpModule` (`src/modules/totp/`) | Inside `OtpModule` or `AuthModule` | `AuthModule` imports `UsersModule`; putting TOTP in `AuthModule` would recreate the cycle solved by `CredentialsModule`. Putting TOTP in `OtpModule` mixes Redis email-OTP scripts with AES-GCM/DB credentials. |
| 3 | **Secret encryption key separation** | Dedicated `TOTP_ENCRYPTION_KEYS` (32-byte keys) + lazy re-encryption | Reuse `HMAC_PEPPERS` | Reusing HMAC keys for AES-GCM violates key separation. A versioned key map mirrors `HMAC_PEPPERS` + `HMAC_PEPPER_CURRENT`; lazy re-encryption on successful verification migrates rows to the current key without a bulk job. |
| 4 | **Pending setup storage** | Redis (`auth:{<totpStateDigest>}:totp-setup-state`) with TTL + `PENDING_STATE_SCRIPTS` | Unverified rows in `user_totp_credentials` | Redis TTL cleans up abandoned QR setups, `claim` prevents concurrent confirms, and `user_totp_credentials` only holds verified authenticators. |
| 5 | **Fixed standard TOTP parameters** | RFC 6238 defaults (SHA1, 6 digits, 30 s) hard-coded in `TotpCryptoService` | Persisting per-row TOTP parameter columns | Mainstream authenticators default to (and some only support) these values. `created_at` already records activation time, so the table stays minimal. |
| 6 | **Recovery-code hashing** | `PepperService` HMAC-SHA256 (`HashPurpose.RECOVERY_CODE`) with 80-bit random codes | Argon2id (`HashingService`) | Checking 10 Argon2id hashes per request would take ~500–1000 ms and exhaust `Argon2Service`'s semaphore (`ARGON2_MAX_CONCURRENCY=4`). 80-bit codes + server-side pepper + `(user_id, code_hash)` lookup are O(1) and offline-resistant. |
| 7 | **Recovery-code storage** | Normalized `user_recovery_codes` table | `jsonb` array on `users` | Enables atomic single-use consumption, partial indexing (`WHERE used_at IS NULL`), and per-code `pepper_version`. |
| 8 | **Login challenge storage** | Reuse `LoginChallengeService` in Redis; remove the login resend endpoint | New PostgreSQL challenge table | Ephemeral challenges (`OTP_EXPIRATION_TIME`, 300 s) bound to `userAgentHash` already use atomic `claim`/`release`/`consume`. TOTP codes are generated on the device, so there is nothing to resend. |
| 9 | **Replay & brute-force protection** | PostgreSQL `last_used_step` is the **single source of truth** for replay. Redis holds only attempt counters/locks (separate TOTP and recovery keys). Replaying the already-accepted `last_used_step` (`matchedStep === last_used_step`) returns `OTP_INVALID` without incrementing TOTP failures; invalid codes and older steps (`matchedStep < last_used_step`) still increment | Redis replay key, or counting same-step retries as brute-force failures | A DB conditional update survives Redis restarts/eviction and commits atomically with the session row. Not penalizing `matchedStep === last_used_step` prevents double-clicks or network retries of an accepted code from causing false lockouts, while invalid guesses and older-step replays remain throttled. |
| 10 | **Session behavior on disable & recovery** | Disable revokes all *other* sessions (`TWO_FACTOR_DISABLED`); recovery-code login keeps sessions and sends a notice | Revoke all on recovery login, or keep sessions on disable | Disabling 2FA lowers protection, so other sessions are invalidated while the current one stays; recovery login is a valid second factor, and the owner is alerted. |
| 11 | **Fail-closed login on drift** | `two_factor_enabled = true` without a credential row → generic `401` (no attempt-counter increment) + error log (`userId` only) | Fall back to password-only login | Drift (backup restore, manual delete, partial migration) must never silently downgrade an account to single-factor. Password validation succeeded, so password failure counters stay untouched; support resolves via runbook. |
| 12 | **Deployment unit & legacy reset** | Users 2FA endpoints + login refactor + Email-OTP 2FA removal + soft-delete cleanup + `ResetLegacyEmailOtpTwoFactor` in **one stage (one PR, ordered commits)** using **stop-then-start deployment** (stop all old instances → run migrations → start new instances); DDL migration (`AddTotpAndRecoveryCodes`) ships earlier in Stage 2 | Separate stages for endpoints and login; reset inside the DDL migration; rolling deploy during migration B | Shipping endpoints without login breaks TOTP users; rolling deploys during `ResetLegacyEmailOtpTwoFactor` allow old instances to re-enable Email-OTP 2FA after the reset `UPDATE`, locking users out under fail-closed login. Stop-then-start prevents that race completely. |
| 13 | **Redis key purpose** | Rename `HashPurpose.TWO_FACTOR_ENROLLMENT` → `TOTP_STATE`; add `RECOVERY_CODE` | Add `TOTP_STATE` and delete `TWO_FACTOR_ENROLLMENT` later | One enum member keeps a single owner for 2FA Redis keys and avoids a dangling member between stages. |

---

## 6. Database Schema Proposal

### 6.1 Justification & Exact Schema Specification

1. **`users` table:** No column change. `users.two_factor_enabled` (`boolean`, default `false`) remains the single 2FA flag.

2. **New table `user_totp_credentials` (Stage 2):** Stores AES-256-GCM ciphertext (`encrypted_secret`), `key_version`, and `last_used_step`. Kept separate from `users` (no accidental serialization, slim profile queries) and from `user_credentials` (separates Argon2 password hashes from encrypted TOTP secrets).
   - `updated_at` is **not** maintained automatically by raw SQL `UPDATE`s. Every repository `UPDATE` on this table (`updateLastUsedStepIfNewer`, lazy re-encryption) must set `updated_at = now()` explicitly.

3. **New table `user_recovery_codes` (Stage 2):** Stores 10 single-use recovery-code HMAC digests (`bytea`, 32 bytes) per user.

4. **`user_sessions` revocation reason (Stage 2):** Append `TWO_FACTOR_DISABLED = 'two_factor_disabled'` to `SessionRevokeReason` (`src/modules/sessions/enums/session-revoke-reason.enum.ts`) and update `user_sessions_reason_valid` idempotently using the exact existing constraint list from `1770000000002-AddEmailChangedSessionRevokeReason.ts` plus `'two_factor_disabled'`.

5. **Deletion behavior:** Both new tables use `ON DELETE CASCADE` to `users(id)`. **Accounts are soft-deleted** (`status = 'deleted'`, `deleted_at`), so the cascade does not fire in normal operation; `UsersService` must delete these rows explicitly in the soft-delete transaction (Section 9.9).

6. **No temporary challenge table:** Login challenges and pending TOTP setup state remain in Redis.

7. **Two migrations, shipped in different stages:**
   - `1770000000003-AddTotpAndRecoveryCodes` (**Stage 2**, DDL only, reversible before Stage 4 ships).
   - `1770000000004-ResetLegacyEmailOtpTwoFactor` (**Stage 4**, data reset + transient notice-tracking table, **irreversible**).
   - Generate entity-backed DDL with `npm run migration:generate` so constraint and index names match TypeORM metadata, then review it against the target SQL below. `test/migrations.migration.int-spec.ts` requires `createSchemaBuilder().log()` to return no `upQueries`.

**Migration A — `AddTotpAndRecoveryCodes` (Stage 2, DDL only):**

```sql
CREATE TABLE user_totp_credentials (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid        NOT NULL
                               REFERENCES users(id) ON DELETE CASCADE,
  -- 12-byte IV || 16-byte GCM tag || ciphertext
  encrypted_secret bytea       NOT NULL
                               CHECK (octet_length(encrypted_secret) BETWEEN 44 AND 256),
  key_version      smallint    NOT NULL DEFAULT 1 CHECK (key_version >= 1),
  last_used_step   bigint      CHECK (last_used_step IS NULL OR last_used_step >= 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),  -- set explicitly by every UPDATE
  CONSTRAINT user_totp_credentials_user_uq UNIQUE (user_id)
);

CREATE TABLE user_recovery_codes (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid        NOT NULL
                             REFERENCES users(id) ON DELETE CASCADE,
  code_hash      bytea       NOT NULL CHECK (octet_length(code_hash) = 32),
  pepper_version smallint    NOT NULL DEFAULT 1 CHECK (pepper_version >= 1),
  used_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_recovery_codes_user_code_uq UNIQUE (user_id, code_hash)
);

CREATE INDEX user_recovery_codes_user_unused_idx
  ON user_recovery_codes (user_id)
  WHERE used_at IS NULL;

ALTER TABLE user_sessions DROP CONSTRAINT IF EXISTS user_sessions_reason_valid;
ALTER TABLE user_sessions ADD CONSTRAINT user_sessions_reason_valid CHECK (
  revoke_reason IN (
    'logout', 'logout_all', 'password_change', 'password_reset',
    'account_suspended', 'account_deleted', 'admin_revoked', 'reuse_detected',
    'suspicious_activity', 'max_sessions_exceeded', 'email_changed',
    'two_factor_disabled'
  )
);
```

`down()`: drops `user_recovery_codes` and `user_totp_credentials`, drops `user_sessions_reason_valid`, and restores the exact previous constraint list from `1770000000002-AddEmailChangedSessionRevokeReason.ts` (`'logout', 'logout_all', 'password_change', 'password_reset', 'account_suspended', 'account_deleted', 'admin_revoked', 'reuse_detected', 'suspicious_activity', 'max_sessions_exceeded', 'email_changed'`). It is only safe before Stage 4 is deployed (afterwards rows may reference `'two_factor_disabled'` and credentials would be lost).

**Migration B — `ResetLegacyEmailOtpTwoFactor` (Stage 4, data reset, irreversible):**

```sql
-- Transient table: records exactly the users whose flag is reset, in the same transaction.
-- Accessed via raw SQL only (no TypeORM entity), so it does not affect schema-diff parity.
CREATE TABLE IF NOT EXISTS two_factor_legacy_reset_notices (
  user_id     uuid        PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  reset_at    timestamptz NOT NULL DEFAULT now(),
  notified_at timestamptz
);

WITH reset AS (
  UPDATE users u
  SET    two_factor_enabled = false,
         updated_at = now()
  WHERE  u.two_factor_enabled = true
    AND  NOT EXISTS (
           SELECT 1 FROM user_totp_credentials c WHERE c.user_id = u.id
         )
  RETURNING u.id
)
INSERT INTO two_factor_legacy_reset_notices (user_id)
SELECT id FROM reset
ON CONFLICT (user_id) DO NOTHING;
```

- **Capturing affected users:** The `UPDATE ... RETURNING` and `INSERT` run in one statement inside the migration transaction, so the recorded set is exactly the reset set (no race with a separate pre-step export, and no PII export file). `ON CONFLICT (user_id) DO NOTHING` makes the reset block safe to re-run as an idempotent fallback if needed. Email, display name, and locale are read from `users` at send time, not copied into the notice table.
- **`down()` is NOT reversible (data loss by design):** it throws an explicit error, following the existing `InitialAuthSchema1769999999999.down()` pattern, because the previous `two_factor_enabled = true` values are intentionally discarded.
- **Cleanup:** After `LegacyTwoFactorResetNotifier` has drained all rows, a follow-up migration (Stage 5) drops `two_factor_legacy_reset_notices` and the notifier is removed.

### 6.2 Entity Relationship Diagram

```mermaid
erDiagram
  users ||--o| user_credentials : "has password"
  users ||--o| user_totp_credentials : "has TOTP secret"
  users ||--o{ user_recovery_codes : "has recovery codes"
  users ||--o{ user_sessions : "owns sessions"
  users ||--o| two_factor_legacy_reset_notices : "transient legacy reset notice"

  users {
    uuid id PK
    text email UK
    boolean two_factor_enabled
    text status
    timestamptz deleted_at
  }

  user_totp_credentials {
    uuid id PK
    uuid user_id FK, UK
    bytea encrypted_secret
    smallint key_version
    bigint last_used_step
    timestamptz created_at
    timestamptz updated_at
  }

  user_recovery_codes {
    uuid id PK
    uuid user_id FK
    bytea code_hash
    smallint pepper_version
    timestamptz used_at
    timestamptz created_at
  }

  two_factor_legacy_reset_notices {
    uuid user_id PK, FK
    timestamptz reset_at
    timestamptz notified_at
  }
```

---

## 7. Authentication Flow Diagrams

### 7.1 Enable TOTP Flow

Order for confirmation: **claim → verify code → DB transaction → consume Redis state**. Any failure after the claim releases it, so the user can retry with the same QR code until the pending state expires.

```mermaid
sequenceDiagram
  autonumber
  participant U as Authenticated User
  participant UC as UsersController
  participant USS as UserSecurityService
  participant CV as CredentialVerificationService
  participant TS as TotpService
  participant CS as Redis (CacheService)
  participant DB as PostgreSQL (TransactionService)
  participant MP as MailProducer

  U->>UC: POST /users/me/2fa/enable/request { password }
  UC->>USS: requestTotpEnrollment(userId, password)
  USS->>CV: verifyPassword(userId, password)
  alt two_factor_enabled is already true
    USS-->>U: 409 TWO_FACTOR_ALREADY_ENABLED
  else 2FA disabled
    USS->>TS: startEnrollment(userId, email)
    TS->>TS: Generate 20-byte secret, encrypt with AES-256-GCM (AAD bound to userId)
    TS->>CS: SET totp-setup-state { encryptedSecret, keyVersion, operationId } EX 600 and DEL claim key
    TS->>TS: Build otpauth URI and QR data URL
    USS-->>U: 200 { secret, otpauthUri, qrCodeDataUrl, expiresAt } (2FA still disabled)
  end

  U->>UC: PATCH /users/me/2fa/enable/confirm { code }
  UC->>USS: confirmTotpEnrollment(userId, code)
  USS->>TS: claimPendingEnrollment(userId)
  TS->>CS: PENDING_STATE_SCRIPTS.claim(stateKey, claimKey)
  alt No/expired pending state or concurrent claim
    USS-->>U: 400 TWO_FACTOR_SETUP_EXPIRED
  else Pending state claimed
    USS->>TS: verifyPendingCode(userId, claim, code) at single now returns matchedStep
    alt Invalid code, lock, or any failure after claim (including DB rollback)
      USS->>TS: releasePendingEnrollment(userId, claim)
      TS->>CS: PENDING_STATE_SCRIPTS.release(claimKey)
      USS-->>U: 400 OTP_INVALID or 429 RATE_LIMITED or 409 TWO_FACTOR_ALREADY_ENABLED
    else Valid code
      Note over USS,DB: Single DB transaction
      USS->>DB: lockUserSessions(userId) and re-check two_factor_enabled is false
      USS->>TS: persistEnrollment(userId, pendingSecret, matchedStep, em)
      TS->>DB: INSERT user_totp_credentials (last_used_step = matchedStep) and replace user_recovery_codes
      USS->>DB: UPDATE users SET two_factor_enabled = true
      USS->>DB: COMMIT
      USS->>TS: consumePendingEnrollment(userId, claim)
      TS->>CS: PENDING_STATE_SCRIPTS.consume(stateKey, claimKey)
      USS->>MP: enqueueTwoFactorNotice({ variant: 'enabled' })
      USS-->>U: 200 { recoveryCodes } (shown once, never stored in plaintext)
    end
  end
```

A `false` result from `consumePendingEnrollment` after a successful commit is logged as a warning and does not fail the request: the DB commit is the source of truth, and the in-transaction re-check under the row lock prevents double enrollment. Because `last_used_step` is initialized to `matchedStep`, the frontend should prompt the user to wait for the next 30-second code before testing a new login.

### 7.2 Login with TOTP or Recovery Code

The TOTP step update (or recovery-code consumption) runs **inside the same DB transaction** as `AuthSessionIssuer.createSessionWithin`. If session creation fails, the step update rolls back and the code is not burned. The challenge is consumed after commit, in `finalize`'s `beforeActivation` hook.

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant LS as AuthController / LoginService
  participant LCS as LoginChallengeService
  participant TS as TotpService
  participant DB as PostgreSQL (TransactionService)
  participant ASI as AuthSessionIssuer
  participant MP as MailProducer

  C->>LS: POST /auth/login { email, password }
  LS->>LS: Lock check, Argon2id verify, active and verified user
  alt two_factor_enabled is false
    LS->>ASI: Existing password-only session flow (unchanged)
    LS-->>C: 200 SessionTokenResult and Set-Cookie
  else two_factor_enabled is true and no TOTP credential row
    LS->>LS: securityEvent auth.two_factor_credential_missing { userId }
    LS-->>C: 401 AUTH_INVALID_CREDENTIALS (fail closed, no attempt increment)
  else two_factor_enabled is true and credential row exists
    LS->>LCS: create(userId, userAgentHash)
    LS-->>C: 200 { requiresVerification: true, challengeId, expiresAt }
  end

  C->>LS: POST /auth/login/verify { challengeId, code } or POST /auth/login/recovery { challengeId, recoveryCode }
  LS->>LCS: claim(challengeId)
  LS->>LS: Verify userAgentHash, active verified user, 2FA enabled with credential row
  Note over LS,DB: Single DB transaction
  LS->>DB: lockUserSessions(userId)
  alt TOTP code
    LS->>TS: verifyUserTotp(userId, code, em) at single now
    TS->>DB: UPDATE user_totp_credentials SET last_used_step, updated_at, lazy re-encryption WHERE last_used_step is null or lower
  else Recovery code
    LS->>TS: consumeRecoveryCode(userId, recoveryCode, em)
    TS->>DB: UPDATE user_recovery_codes SET used_at WHERE unused and count remaining
  end
  LS->>ASI: createSessionWithin(em), recordLogin, enforceActiveSessionLimitInTransaction
  LS->>DB: COMMIT (failure rolls back the step update or recovery consumption)
  LS->>ASI: finalize(reply) with beforeActivation hook
  ASI->>LCS: consume(challengeId, claimId)
  ASI-->>LS: Activate JTI, reset login attempts, set refresh cookie
  opt Recovery code was used
    LS->>MP: enqueueTwoFactorNotice({ variant: 'recovery_used', remainingCodesCount })
  end
  LS-->>C: 200 SessionTokenResult and Set-Cookie
  Note over LS,LCS: Any failure before consume releases the claim via release(challengeId, claimId)
```

### 7.3 Disable TOTP Flow

```mermaid
sequenceDiagram
  autonumber
  participant U as Authenticated User
  participant UC as UsersController
  participant USS as UserSecurityService
  participant CV as CredentialVerificationService
  participant TS as TotpService
  participant DB as PostgreSQL (TransactionService)
  participant SS as SessionsService
  participant MP as MailProducer

  U->>UC: PATCH /users/me/2fa/disable { password, code or recoveryCode }
  UC->>USS: disableTwoFactor(user, dto)
  USS->>CV: verifyPassword(userId, password) before taking the row lock
  Note over USS,DB: Single DB transaction
  USS->>DB: lockUserSessions(userId) and check two_factor_enabled
  alt two_factor_enabled is false
    USS-->>U: 409 TWO_FACTOR_NOT_ENABLED
  else two_factor_enabled is true
    alt TOTP code
      USS->>TS: verifyUserTotp(userId, code, em) using the TOTP attempt counter
    else Recovery code
      USS->>TS: consumeRecoveryCode(userId, recoveryCode, em) using the recovery attempt counter
    end
    USS->>TS: removeAllForUser(userId, em)
    TS->>DB: DELETE user_totp_credentials and user_recovery_codes
    USS->>DB: UPDATE users SET two_factor_enabled = false
    USS->>SS: revokeUserSessionsInTransaction(userId, TWO_FACTOR_DISABLED, em, currentSessionId)
    USS->>DB: COMMIT
    USS->>SS: writeRevocationState(revokedSessionIds)
    USS->>TS: clearPendingState(userId)
    USS->>MP: enqueueTwoFactorNotice({ variant: 'disabled' })
    UC-->>U: 200 response.users.twoFactorDisabled
  end
```

---

## 8. API Contracts

All routes use global prefix `/api/v1`, `Cache-Control: no-store` via `installAuthNoStoreHook`, `ResponseInterceptor`, `CustomValidationPipe`, and explicit `@AuthThrottle(...)`.

### 8.1 TOTP & Recovery Settings (`UsersController` — Authenticated)

| Method & Path | Request DTO | Success Status & Response Key | Error Responses | Throttles |
|---|---|---|---|---|
| `POST /users/me/2fa/enable/request` | `ReauthenticateDto` (`password`) | `200` (`response.users.twoFactorSetupInitiated`) — `{ secret, otpauthUri, qrCodeDataUrl, expiresAt }` | `401 AUTH_INVALID_CREDENTIALS` (wrong password); **`409 TWO_FACTOR_ALREADY_ENABLED`** if `two_factor_enabled` is already `true` (changing authenticator = disable, then enable) | `authSensitiveIp`, `authSensitiveIdentifier` |
| `PATCH /users/me/2fa/enable/confirm` | `VerificationCodeDto` (`code`) | `200` (`response.users.twoFactorEnabled`) — `{ recoveryCodes: string[] }` | **`400 TWO_FACTOR_SETUP_EXPIRED`** (no/expired pending state or concurrent claim unavailable); `400 OTP_INVALID`; `429 RATE_LIMITED` (TOTP lock); `409 TWO_FACTOR_ALREADY_ENABLED` | `authOtpVerifyIp`, `authSensitiveIdentifier` |
| `PATCH /users/me/2fa/disable` | `DisableTwoFactorDto` (`password`, plus `code` XOR `recoveryCode`) | `200` (`response.users.twoFactorDisabled`) — `null` | `401 AUTH_INVALID_CREDENTIALS` (wrong password); **`409 TWO_FACTOR_NOT_ENABLED`** if 2FA is not enabled; `400 OTP_INVALID`; `429 RATE_LIMITED` (TOTP or recovery lock) | `authSensitiveIp`, `authSensitiveIdentifier` |
| `GET /users/me/2fa/recovery-codes/status` | — | `200` (`response.users.recoveryCodesRetrieved`) — `{ remainingCount: number }` | — | `authUserIp`, `authUserIdentifier` |
| `POST /users/me/2fa/recovery-codes/regenerate` | `ReauthenticateWithTotpDto` (`password`, `code`) | `200` (`response.users.recoveryCodesRegenerated`) — `{ recoveryCodes: string[] }` | `401 AUTH_INVALID_CREDENTIALS` (wrong password); `409 TWO_FACTOR_NOT_ENABLED`; `400 OTP_INVALID`; `429 RATE_LIMITED` (TOTP lock) | `authSensitiveIp`, `authSensitiveIdentifier` |

New `ErrorCode` values (with `en`/`ar` messages in `src/i18n/{en,ar}/error.json`):
- `ErrorCode.TWO_FACTOR_ALREADY_ENABLED` → `error.twoFactor.alreadyEnabled` (`409`)
- `ErrorCode.TWO_FACTOR_NOT_ENABLED` → `error.twoFactor.notEnabled` (`409`)
- `ErrorCode.TWO_FACTOR_SETUP_EXPIRED` → `error.twoFactor.setupExpired` (`400`)

> **Authenticated-route status codes & reauthentication note:** `401` for invalid 2FA challenge/code state (`AUTH_CODE_INVALID`) is used **only** on the public login routes (`/auth/login*`); authenticated 2FA state errors on `/users/me/2fa/*` use `400` (`TWO_FACTOR_SETUP_EXPIRED`) or `409` (`TWO_FACTOR_NOT_ENABLED`, `TWO_FACTOR_ALREADY_ENABLED`) so frontend token-refresh interceptors are never triggered by setup/state errors. Wrong-password responses on `/users/me/2fa/*` still follow the existing `ReauthenticateDto` convention (`401 AUTH_INVALID_CREDENTIALS` via `CredentialVerificationService`), and frontend HTTP interceptors must check the error code / route rather than treating a reauthentication password mismatch as a session logout.

> **Retired User Routes:** The legacy `me/two-factor/enable/request`, `me/two-factor/enable/confirm`, and `me/two-factor/disable` routes are removed in Stage 4 and replaced by the `/users/me/2fa/*` endpoints above.

### 8.2 Login Challenge & Recovery (`AuthController` — `@Public()`, Origin-checked on cookie-setting routes)

| Method & Path | Request DTO | Success Status & Response Key | Error Responses | CSRF / Throttles |
|---|---|---|---|---|
| `POST /auth/login` | `LoginDto` (`email`, `password`) | `200` — `SessionTokenResult`, or `{ requiresVerification: true, challengeId, expiresAt }` (`response.auth.loginChallengeIssued`) | `401 AUTH_INVALID_CREDENTIALS` (including the fail-closed credential check) | `CookieCsrfGuard` allowlist; `authLoginIp`, `authLoginIdentifier` |
| `POST /auth/login/verify` | `VerifyLoginDto` (`challengeId`, `code`) | `200` (`response.auth.loginVerified`) — `SessionTokenResult` + refresh cookie | `401 AUTH_CODE_INVALID`; `400 OTP_INVALID` (invalid or replayed); `429 RATE_LIMITED` (TOTP lock) | `CookieCsrfGuard` allowlist; `authOtpVerifyIp`, `authChallengeIdentifier` |
| `POST /auth/login/recovery` | `VerifyLoginRecoveryDto` (`challengeId`, `recoveryCode`) | `200` (`response.auth.loginVerified`) — `SessionTokenResult` + refresh cookie | `401 AUTH_CODE_INVALID`; `400 OTP_INVALID`; `429 RATE_LIMITED` (recovery lock) | **Add to `CookieCsrfGuard` allowlist**; `authOtpVerifyIp`, `authChallengeIdentifier` |

> **Removed Auth Route:** The login resend endpoint (`AuthController.resendLogin`, `ResendLoginDto`) is removed in Stage 4 because TOTP codes are generated locally by the user's authenticator app.

---

## 9. Security Considerations

### 9.1 TOTP Secret Encryption, Key Management & Lazy Re-encryption
- Encrypt secrets with **AES-256-GCM** (`node:crypto` `createCipheriv('aes-256-gcm', key, iv)`, fresh 12-byte `randomBytes(12)` IV, 16-byte auth tag), serialized as `12-byte IV || 16-byte tag || ciphertext` (`bytea`, 44–256 bytes).
- Bind AAD to `userId` (`Buffer.from(\`totp:\${userId}\`, 'utf8')`) so ciphertext cannot be transplanted across users.
- Configure `TOTP_ENCRYPTION_KEYS` (JSON map `{ "1": "<hex/base64 32-byte key>" }`) and optional `TOTP_ENCRYPTION_KEY_CURRENT` (defaults to the highest version, like `HMAC_PEPPER_CURRENT`).
- **Lazy re-encryption:** on every successful `verifyUserTotp`, if `key_version != TOTP_ENCRYPTION_KEY_CURRENT`, re-encrypt the secret with the current key and update `encrypted_secret`, `key_version`, and `updated_at = now()` in the **same** `UPDATE`/transaction as `last_used_step`. If the transaction rolls back, the re-encryption rolls back too. Old key versions stay configured until no rows reference them.

### 9.2 Time-Window Tolerance & Single-Timestamp Evaluation
- Standard RFC 6238 (SHA1, 6-digit codes, 30-second period) with symmetric `window = TOTP_WINDOW` (default `1`, bounded `0..2`, i.e. ±30 seconds at default) to tolerate normal clock skew while keeping the guess surface at 3 per 1,000,000 per attempt.
- **Single timestamp per verification:** `TotpCryptoService` captures `const now = Date.now()` once per verify call, passes `timestamp: now` into `totp.validate({ token, window, timestamp: now })`, and computes `currentStep = Math.floor(now / 1000 / 30)` from that exact `now`, so `matchedStep = currentStep + delta` is immune to clock tick boundary crossings during verification.

### 9.3 Replay Protection & Enrollment Code UX
- A valid TOTP code for time step $T = \lfloor \text{epochSeconds} / 30 \rfloor$ must **never** be accepted twice.
- **PostgreSQL `last_used_step` is the single source of truth:** `UPDATE user_totp_credentials SET last_used_step = :step, updated_at = now() WHERE user_id = :userId AND (last_used_step IS NULL OR last_used_step < :step)` must affect exactly one row; otherwise the code is treated as replayed (`400 OTP_INVALID`).
- The check is monotonic: once step `T` is accepted, codes for `T-1` and `T` are rejected.
- **Same-step replay vs older-step replay:** When `totp.validate()` matches `matchedStep === existing.lastUsedStep` (e.g., an accidental double-click or retry with the code that just succeeded), `TotpService.verifyUserTotp` rejects with `400 OTP_INVALID` **without** incrementing the TOTP failure counter (Section 9.4). Matches for older steps (`matchedStep < existing.lastUsedStep`) and invalid codes still increment the counter.
- **Enrollment code UX:** `persistEnrollment` saves the initial confirmation code's step as `last_used_step`. Consequently, if a user immediately logs in within the same 30-second step using the exact enrollment confirmation code, it is rejected by `last_used_step` replay protection; frontend UI should instruct the user to wait for the next generated code after enabling 2FA.
- There is no Redis replay key. Redis is used only for attempt counters and locks (Section 9.4).

### 9.4 Rate Limiting & Brute-Force Protection
- **Route layer:** `authOtpVerifyIp` + `authChallengeIdentifier` on `/auth/login/verify` and `/auth/login/recovery`; `authOtpVerifyIp` + `authSensitiveIdentifier` on enable confirm; `authSensitiveIp` + `authSensitiveIdentifier` on disable and regenerate.
- **Domain layer (inside `TotpService`):** the per-user TOTP failure counter and lock live **inside `TotpService.verifyUserTotp`** (and `verifyPendingCode`), so they protect every path that verifies a TOTP code: `/auth/login/verify`, `PATCH /users/me/2fa/disable`, `POST /users/me/2fa/recovery-codes/regenerate`, and enrollment confirm. A stolen access token therefore cannot be used to brute-force codes through `/disable`, and minting fresh `challengeId`s via `POST /auth/login` does not reset the count.
- **False-lockout prevention on accepted-step replay:** Replaying the immediately preceding accepted step (`matchedStep === existing.lastUsedStep`) for the same user returns `400 OTP_INVALID` **without** incrementing the TOTP failure counter, preventing accidental double-clicks or retries from locking out the user. Wrong codes (`delta === null`) and older-step replays (`matchedStep < existing.lastUsedStep`) increment the counter as normal.
- **Separate recovery counter:** `TotpService.consumeRecoveryCode` uses a **separate** counter/lock key. A TOTP lock (for example, triggered by an attacker who knows the password) cannot block a legitimate recovery-code login, and vice versa.
- Keys (namespace `REDIS_PREFIXES.AUTH`, digest via `HashPurpose.TOTP_STATE`): `auth:{<digest>}:totp-failures`, `auth:{<digest>}:totp-lock`, `auth:{<digest>}:recovery-failures`, `auth:{<digest>}:recovery-lock`.
- Limits: `TOTP_MAX_FAILED_ATTEMPTS` (default `5`) / `TOTP_LOCK_SECONDS` (default `900`) and `RECOVERY_CODE_MAX_FAILED_ATTEMPTS` (default `5`) / `RECOVERY_CODE_LOCK_SECONDS` (default `900`). Locked responses return `429 RATE_LIMITED` with `Retry-After`, consistent with existing OTP locks.
- Prefer reusing the parameterized `login-attempt.lua` / `login-lock-ttl.lua` / `reset-login-attempt.lua` scripts used by `LoginAttemptService` if their semantics fit; otherwise add `src/infrastructure/redis/lua/totp-attempt.lua`.

### 9.5 Temporary Challenge Expiration, Binding, Fail-Closed Login & Support Runbook
- Reuse `LoginChallengeService` (TTL `OTP_EXPIRATION_TIME`, default `300s`), bound to `userAgentHash` (`sha256(userAgent)`), claimed atomically before verification, and consumed once so concurrent `/verify` or `/recovery` requests produce at most one session.
- Never reset `LoginAttemptService` password failure counters until the second factor succeeds and `AuthSessionIssuer.finalize` activates the session (`afterActivation`).
- **Fail-closed:** if `users.two_factor_enabled = true` and no `user_totp_credentials` row exists (drift, restore from backup, manual delete), `LoginService` MUST reject the login with the generic `401 AUTH_INVALID_CREDENTIALS` and log an error containing `userId` only. It must NEVER fall back to password-only login. The fail-closed rejection does **not** increment `LoginAttemptService` failure counters because password verification already succeeded. The same check runs again on `/auth/login/verify` and `/auth/login/recovery` before the transaction.

```ts
// LoginService.login — immediately after password, status, and email-verification checks
if (user.twoFactorEnabled) {
  const hasCredential = await this.totpService.hasActiveCredential(user.id);
  if (!hasCredential) {
    this.logger.securityEvent(
      'auth.two_factor_credential_missing',
      { userId: user.id },
      'error',
    );
    // Password was valid: do NOT increment LoginAttemptService counters
    throw this.invalidLogin(); // generic 401 AUTH_INVALID_CREDENTIALS, never password-only
  }
  return this.startLoginChallenge(user, deviceInfo); // no OtpService call
}
return this.issueLoginSession(user.id, email, deviceInfo, reply);
```

The reverse drift (credential row present while `two_factor_enabled = false`) is prevented by the transactional writes in Sections 7.1 and 7.3; it is not treated as 2FA-enabled.

- **Support runbook for locked/drifted accounts:** When `auth.two_factor_credential_missing` occurs for a legitimate user, support verifies the user's identity through external out-of-band verification and clears the orphaned flag in PostgreSQL:
  ```sql
  UPDATE users SET two_factor_enabled = false, updated_at = now() WHERE id = :id;
  ```
  The user can then sign in and optionally re-enroll TOTP.

### 9.6 Recovery-Code Security
- Generate 10 codes, each with 80 bits of entropy (`randomBytes(10)` encoded as 16 Crockford Base32 characters from `0123456789ABCDEFGHJKMNPQRSTVWXYZ`, displayed as `XXXX-XXXX-XXXX-XXXX`).
- **Normalization before hashing:** strip hyphens and spaces, uppercase, then apply the Crockford mapping `I` → `1`, `L` → `1`, `O` → `0`. Input that is not exactly 16 characters of the Crockford alphabet after normalization is rejected without a DB lookup and counted as a failed recovery attempt.
- Store only `PepperService.hash(HashPurpose.RECOVERY_CODE, normalizedCode)` (`32-byte` `bytea` + `pepper_version`).
- Consume atomically inside the caller's transaction: `UPDATE user_recovery_codes SET used_at = now() WHERE user_id = :userId AND code_hash = :hash AND used_at IS NULL` (checking each configured pepper version if peppers were rotated).
- Regeneration replaces all codes (`DELETE` + `insertMany`) inside one `TransactionService` transaction after password + TOTP verification.

### 9.7 Secret & Code Redaction in Logs
- `AppLogger` already redacts keys containing `secret`, `token`, `hash`, `otp`, `password`, `pepper`. Add `otpauth`, `qrcode`, `recoverycode`, `recoverycodes` to the redaction rules in `src/common/logger/logger.service.ts`. Never log plaintext secrets, `otpauth://` URIs, QR data URLs, TOTP codes, or recovery codes. Security events carry `userId` (and `recipientHash` for mail) only.

### 9.8 Transaction Boundaries, Ordering & Concurrency
- **Login (TOTP or recovery):** `claim` challenge → pre-checks (user agent, active user, fail-closed credential check) → one DB transaction: `lockUserSessions(userId)` → `verifyUserTotp` (step update + lazy re-encryption) **or** `consumeRecoveryCode` → `createSessionWithin` → `recordLogin` → `enforceActiveSessionLimitInTransaction` → commit → `AuthSessionIssuer.finalize` with a `beforeActivation` hook that calls `LoginChallengeService.consume`. If `consume` returns `false`, the hook throws and `finalize`'s existing compensation revokes the new session and returns no tokens (the step stays burned in that rare case, which is safe). Any failure before `consume` releases the claim.

  ```ts
  // LoginService.verifyLogin (sketch)
  const { session, user, evicted } = await this.transactionService.runInTransaction(async (em) => {
    await this.sessionsService.lockUserSessions(userId, em);
    await this.totpService.verifyUserTotp(userId, dto.code, em); // step update + re-encryption
    const created = await this.authSessionIssuer.createSessionWithin(em, lockedUser, deviceInfo);
    // recordLogin + enforceActiveSessionLimitInTransaction ...
  });
  return this.authSessionIssuer.finalize(session, reply, {
    beforeActivation: async () => {
      consumed = await this.loginChallenges.consume(dto.challengeId, claim.claimId);
      if (!consumed) throw this.invalidChallenge();
    },
    afterActivation: async () => { /* reset login attempts, fence evicted sessions */ },
  });
  ```
- **Enrollment confirm:** `claim` → `verifyPendingCode` → DB transaction (row lock, re-check, persist credential + recovery codes, set flag) → `consume` Redis state. Any failure after `claim` calls `release`.
- **Disable, regeneration, and soft delete** lock the `users` row (`lockUserSessions`) before mutating `user_totp_credentials`, `user_recovery_codes`, `users.two_factor_enabled`, and `user_sessions`. Password verification (Argon2) runs **before** the row lock.
- Disable revokes all *other* active sessions (`SessionRevokeReason.TWO_FACTOR_DISABLED`, keeping the current one) and calls `SessionsService.writeRevocationState` post-commit.
- Notice emails are enqueued post-commit; enqueue failures are logged with `recipientHash` only and never roll back an authenticated session or a committed state change.

### 9.9 Account Lifecycle: Soft Delete, Password Reset, Lost Authenticator & Legacy Reset
- **Soft delete cleanup:** `ON DELETE CASCADE` does **not** fire on soft deletion. The `UsersService.deleteAccount` transaction must call `TotpService.removeAllForUser(userId, em)` (deleting `user_totp_credentials` and `user_recovery_codes`) and set `two_factor_enabled = false` in the same `UPDATE` that sets `status = 'deleted'` and `deleted_at`. Any other path that sets `UserStatus.DELETED` (for example `UsersService.setStatus`) must perform the same cleanup. Pending Redis setup state is cleared post-commit (`clearPendingState`).
- **Password reset:** `POST /auth/password-reset/confirm` revokes all sessions (`PASSWORD_RESET`) but **never** clears `two_factor_enabled` or TOTP credentials.
- **Lost authenticator:** primary self-service recovery is via single-use recovery codes. If both authenticator and all codes are lost, self-service bypass is disallowed; recovery requires external support verification via the runbook in Section 9.5.
- **Legacy reset is a security downgrade:** `ResetLegacyEmailOtpTwoFactor` turns users previously protected by Email-OTP 2FA into password-only accounts. Each affected user receives a one-off bilingual (`en`/`ar`) `legacy_reset` notice asking them to enable TOTP. `LegacyTwoFactorResetNotifier` drains `two_factor_legacy_reset_notices` on application bootstrap and on a `@nestjs/schedule` interval (`ScheduleModule` is already registered in `AppModule`), in batches selected with `FOR UPDATE SKIP LOCKED` so multiple instances never double-claim a row. It enqueues the notice with BullMQ **`jobId = legacy-reset:{userId}`** so a failed commit or retry after enqueueing cannot double-send, then sets `notified_at`; non-active users are marked notified without sending.

### 9.10 Step-up for Account-Takeover Paths (Recommended, requires approval)
- When `two_factor_enabled = true`, Email OTP alone (email change) or the password alone (password change) is weaker than the 2FA protecting login. Recommended hardening:
  - `POST /users/me/email-change/request` (`RequestEmailChangeDto`) additionally requires `code` XOR `recoveryCode`.
  - `POST /auth/change-password` (`ChangePasswordDto`) additionally requires `code` XOR `recoveryCode`.
  - Verification goes through `TotpService.verifyUserTotp` / `consumeRecoveryCode`, so the same attempt counters apply.
- This is **not** part of the mandatory stages. It is tracked as Open Question 6 in Section 15 (reviewer recommends approving and applying the same rule to `DELETE /users/me`).

---

## 10. Library Evaluation

Environment constraints verified on this repository:
- **Node.js:** `v24.20.0` (built-in Web Crypto `globalThis.crypto.subtle` and `node:crypto`).
- **Module System:** `"type": "module"`, `"module": "nodenext"`, `"moduleResolution": "nodenext"`, NestJS v12, TypeScript `6.0.2`.

### 10.1 TOTP Library Comparison

| Criterion | `otpauth` (Approved) | `otplib` v13+ (`otplib` / `@otplib/core` / `@otplib/uri`) | `otplib` v12 (`@otplib/preset-default`) | `speakeasy` |
|---|---|---|---|---|
| **Maintenance** | Actively maintained, stable | Actively maintained (v13 rewrite) | Legacy major version | Unmaintained / abandoned |
| **Crypto Backend** | Native Web Crypto API (`crypto.subtle`), **0 dependencies** | Pluggable (`@noble/hashes`, Node crypto, Web Crypto) | Older JS crypto wrappers | Legacy `crypto.createHmac` |
| **ESM & TS (`nodenext`)** | Native ESM + CJS dual exports + bundled `.d.ts` | Native ESM + TypeScript-first | CJS-first; interop friction under `nodenext` | No built-in TS types, CJS only |
| **Time-Step / Delta Return** | `totp.validate({ token, window, timestamp })` returns `number \| null` (exact integer `delta`) | `verify()` returns `{ valid, delta }` | `verify()` / `checkDelta()` | `verifyDelta()` returns `{ delta }` |
| **Constant-Time Compare** | Yes | Yes | Yes | Naive `===` in older paths |
| **Footprint & Dependencies** | **Single zero-dependency package** | Multi-package (`@otplib/core`, `@otplib/uri`, `@noble/hashes`, `@scure/base`) | Multiple legacy packages | Legacy dependencies |

### 10.2 QR Code Library Comparison

| Library | Maintenance & TS | ESM Compatibility | Decision |
|---|---|---|---|
| `qrcode` + `@types/qrcode` | Mature, standard in Node.js (`qrcode.toDataURL(uri, { errorCorrectionLevel: 'M' })`) | Works via default import in Node ESM | **Approved** for generating `data:image/png;base64,...` without headless browser dependencies. |

### 10.3 Approved Selection

- **TOTP:** **`otpauth`** — zero transitive dependencies, native Node.js v24 Web Crypto, clean `nodenext` ESM + TypeScript types, built-in `Secret` Base32 generator, RFC-compliant `otpauth://` URI serialization, and exact integer `delta` for `last_used_step` replay protection. Wrapped behind `TotpCryptoService` so the rest of the codebase stays decoupled.
- **QR Code:** **`qrcode`** + `@types/qrcode`.

---

## 11. Refactoring Stages

Stages 1–3 are additive and can each be merged and deployed independently without changing runtime auth behavior. **Stage 4 must be a single PR and a single deploy.** Shipping the users 2FA endpoints without the login refactor would let users enable TOTP (`two_factor_enabled = true`) while login still sends Email OTP — a broken state. Running the legacy reset without the login refactor would strip Email-OTP 2FA protection while Email-OTP 2FA still works; running the login refactor without the reset would lock legacy users out through the fail-closed check.

### Stage 1 — Crypto & Configuration Foundation (`EncryptionService` + Env Schema)
- **Objective:** Add versioned AES-256-GCM secret encryption and validated TOTP environment settings without altering runtime auth behavior.
- **Existing files/modules affected:** `src/infrastructure/crypto/crypto.module.ts`, `src/infrastructure/crypto/types/hashed-data.types.ts`, `src/modules/users/services/user-security.service.ts` (reference rename only), `src/config/env.schema.ts`, `src/config/env.schema.spec.ts`, `.env.example`, `.env.test`, `test/integration/setup.ts`, `src/modules/auth/auth.module.spec.ts` (test environment), `src/common/logger/logger.service.ts`.
- **Proposed files to create/modify:**
  - Create `src/infrastructure/crypto/services/encryption.service.ts` & `encryption.service.spec.ts`.
  - Modify `CryptoModule` to provide/export `EncryptionService`.
  - **Rename** `HashPurpose.TWO_FACTOR_ENROLLMENT` → `HashPurpose.TOTP_STATE` (value `'totp_state'`) and update its single reference in `UserSecurityService` (the Email-OTP enrollment keys keep working until Stage 4); add `HashPurpose.RECOVERY_CODE`.
  - Add `TOTP_ENCRYPTION_KEYS` (required), `TOTP_ENCRYPTION_KEY_CURRENT`, `TOTP_ISSUER` (default `APP_NAME`), `TOTP_WINDOW` (`0..2`, default `1`), `TOTP_SETUP_TTL_SECONDS` (default `600`), `TOTP_MAX_FAILED_ATTEMPTS` (default `5`), `TOTP_LOCK_SECONDS` (default `900`), `RECOVERY_CODE_MAX_FAILED_ATTEMPTS` (default `5`), `RECOVERY_CODE_LOCK_SECONDS` (default `900`).
  - Extend `AppLogger` redaction keys (`recoverycode`, `recoverycodes`, `otpauth`, `qrcode`).
- **Responsibilities & boundaries:** Pure cryptographic primitives and config validation; zero business logic.
- **Database changes:** None.
- **API contracts:** None.
- **Security considerations:** 32-byte key validation in `EnvSchema`; AAD binding to `userId`; fresh 12-byte IV per encryption; GCM tag verification on decrypt; key separation from `HMAC_PEPPERS`.
- **Dependencies:** None.
- **Testing requirements:** Unit tests for encrypt/decrypt round-trip, multi-version decryption, `needsReencryption`, tampered ciphertext/tag/AAD rejection, and `env.schema.spec.ts` validation (key lengths, `TOTP_ENCRYPTION_KEY_CURRENT` membership, bounds). Existing Email-OTP 2FA tests stay green after the `HashPurpose` rename.
- **Acceptance criteria:** All existing suites pass; new unit tests pass; `validateEnv` enforces the new settings.

### Stage 2 — Database Schema & `TotpModule` Persistence
- **Objective:** Introduce `user_totp_credentials`, `user_recovery_codes`, and `SessionRevokeReason.TWO_FACTOR_DISABLED` via entities, repositories, and the **DDL-only** migration `AddTotpAndRecoveryCodes`.
- **Existing files/modules affected:** `src/modules/sessions/enums/session-revoke-reason.enum.ts`, `test/migrations.migration.int-spec.ts`.
- **Proposed files to create/modify:**
  - Create `src/modules/totp/entities/user-totp-credential.entity.ts` & `src/modules/totp/entities/user-recovery-code.entity.ts`.
  - Create `src/modules/totp/repositories/user-totp-credential.repository.ts` & `src/modules/totp/repositories/user-recovery-code.repository.ts`.
  - Append `TWO_FACTOR_DISABLED = 'two_factor_disabled'` to `SessionRevokeReason`.
  - Create `src/infrastructure/database/migrations/1770000000003-AddTotpAndRecoveryCodes.ts` (Migration A in Section 6.1; **no data `UPDATE`**; exact constraint list from `1770000000002-AddEmailChangedSessionRevokeReason.ts` + `'two_factor_disabled'`).
- **Responsibilities & boundaries:** Persistence and atomic SQL only:
  - `UserTotpCredentialRepository.updateLastUsedStepIfNewer(userId, step, reencrypted | null, em)` — conditional update that **always sets `updated_at = now()`** and optionally writes `encrypted_secret` + `key_version` (lazy re-encryption).
  - `UserTotpCredentialRepository.insertForUser`, `existsForUser`, `deleteForUser`.
  - `UserRecoveryCodeRepository.consumeIfUnused`, `countUnused`, `replaceForUser`, `deleteForUser`.
- **Database changes:** New tables `user_totp_credentials` and `user_recovery_codes`, partial index, updated `user_sessions_reason_valid`.
- **API contracts:** None.
- **Security considerations:** `ON DELETE CASCADE` to `users(id)` (with explicit soft-delete cleanup added in Stage 4); `octet_length` checks; unique constraints preventing duplicate TOTP rows or duplicate hashes per user.
- **Dependencies:** Stage 1 (`HashPurpose`).
- **Testing requirements:** `npm run test:migrations` verifying fresh-migration and `synchronize()`-first parity (`upQueries: []`) and a `down()` round-trip for `AddTotpAndRecoveryCodes` (confirming `user_sessions_reason_valid` restores the exact pre-existing list); repository tests asserting `updated_at` changes on every `UPDATE`.
- **Acceptance criteria:** Migration suite passes with zero schema diff; no change in `users` data; repositories compile and pass tests.

### Stage 3 — `TotpCryptoService`, `TotpService` & Notification Mail
- **Objective:** Implement TOTP generation/verification (`otpauth` with single `now` timestamp), QR data URLs (`qrcode`), Redis pending setup state, `last_used_step` replay protection (excluding `matchedStep === last_used_step` from failure increments), lazy re-encryption, separate TOTP and recovery attempt counters, recovery-code lifecycle, and the `SEND_TWO_FACTOR_NOTICE` mail job (with optional BullMQ `jobId` deduplication support). No controller or login wiring yet.
- **Existing files/modules affected:** `src/infrastructure/mail/types/mail.types.ts`, `mail.producer.ts` (support optional `jobId`), `mail.service.ts`, `mail.processor.ts`, `templates/mail-templates.service.ts`, `src/i18n/{en,ar}/mail.json`, `src/infrastructure/redis/lua/` (attempt script, if not reusing `login-attempt.lua`).
- **Proposed files to create/modify:**
  - Create `src/modules/totp/totp.module.ts`, `src/modules/totp/services/totp-crypto.service.ts`, `src/modules/totp/services/totp.service.ts`, `src/modules/totp/interfaces/totp.interface.ts`, and their specs.
  - Add `MailJobName.SEND_TWO_FACTOR_NOTICE` with variants `enabled`, `disabled`, `recovery_used` (with `remainingCodesCount` and the `<= 2` low-codes warning), and `legacy_reset`; bilingual `TWO_FACTOR_NOTICE.{ENABLED, DISABLED, RECOVERY_USED, RECOVERY_LOW_WARNING, LEGACY_RESET}` keys in `src/i18n/{en,ar}/mail.json`; `removeOnComplete: true, removeOnFail: true`; recipient-hash logging only.
- **Responsibilities & boundaries:** `TotpModule` imports `CryptoModule`, `DatabaseModule`, `TypeOrmModule.forFeature([...])` (Redis via the global `RedisModule`); exports `TotpService`. Public API as listed in Section 4.2.
- **Database changes:** None.
- **API contracts:** None.
- **Security considerations:** Counters live inside `verifyUserTotp`/`verifyPendingCode` (TOTP key; `matchedStep === last_used_step` does not increment) and `consumeRecoveryCode` (recovery key); single-timestamp step evaluation; replay only via `last_used_step`; Crockford normalization; no plaintext secret or code logging.
- **Dependencies:** Stages 1 & 2.
- **Testing requirements:** Unit tests with `vi.useFakeTimers` for `±1` window acceptance, out-of-window rejection, single-timestamp 30-second boundary alignment, same-step (`matchedStep === last_used_step`) replay returning `OTP_INVALID` without incrementing failure count vs older-step replay incrementing it, lazy re-encryption, counter/lock behavior per key, recovery normalization, single-use consumption, optional `jobId` enqueueing, and mail variant rendering in `en`/`ar`.
- **Acceptance criteria:** All `TotpCryptoService`, `TotpService`, and `Mail*` unit tests pass; existing suites unchanged.

### Stage 4 — Users 2FA Endpoints + Login Refactor + Email-OTP 2FA Removal (single PR / single deploy)
- **Objective:** Atomically switch the application from Email-OTP 2FA to TOTP-only 2FA: new `/users/me/2fa/*` endpoints, refactored login with recovery codes and fail-closed check, soft-delete cleanup, removal of all Email-OTP 2FA artifacts, the irreversible `ResetLegacyEmailOtpTwoFactor` migration, and the one-off `legacy_reset` notifier.
- **PR commit structure (one PR, ordered commits; each commit must build and pass unit tests on its own):**
  1. **Commit 1:** Users `/users/me/2fa/*` endpoints (`UsersModule`, `UsersController`, `UserSecurityService`, DTOs, `ErrorCode`, `error.json`, `response.json`).
  2. **Commit 2:** Login refactor (`AuthModule`, `AuthController`, `LoginService`, `VerifyLoginRecoveryDto`, `CookieCsrfGuard`) + fail-closed credential check.
  3. **Commit 3:** Removal of Email-OTP 2FA artifacts (`OTPTypeEnum.{LOGIN_OTP, ENABLE_2FA, DISABLE_2FA}`, mail templates, `resendLogin`, `ResendLoginDto`, legacy `me/two-factor/*` routes, obsolete i18n keys).
  4. **Commit 4:** Soft-delete cleanup (`UsersService.deleteAccount`, `UsersService.setStatus` deleted path).
  5. **Commit 5:** `1770000000004-ResetLegacyEmailOtpTwoFactor` migration + `LegacyTwoFactorResetNotifier`.
- **Existing files/modules affected:**
  - Users: `src/modules/users/users.module.ts`, `users.controller.ts`, `users.service.ts` (`deleteAccount`, `setStatus` cleanup), `services/user-security.service.ts`, `users.controller.spec.ts`, `users.service.spec.ts`, `services/user-security.service.spec.ts`.
  - Auth: `src/modules/auth/auth.module.ts`, `auth.controller.ts`, `auth.service.ts`, `services/login.service.ts`, `dtos/login-challenge.dto.ts`, `interfaces/login.interface.ts`, `guards/cookie-csrf.guard.ts`, `auth.service.login.spec.ts`, `guards/cookie-csrf.guard.spec.ts`. (`LoginChallengeService` and its state are unchanged.)
  - OTP, Errors & i18n: `src/modules/otp/enums/otp.enum.ts`, `src/modules/otp/otp.service.spec.ts` (switch fixtures from `LOGIN_OTP` to a remaining type), `src/i18n/{en,ar}/mail.json`, `src/i18n/{en,ar}/response.json`, `src/i18n/{en,ar}/error.json`, `src/common/exceptions/error-code.enum.ts`.
  - Tests: `test/auth-http.int-spec.ts` (replace `startTwoFactorLogin` / `clearLoginOtpCooldown` helpers with TOTP fixtures), `test/migrations.migration.int-spec.ts`.
- **Proposed files to create/modify:**
  - DTOs: `src/modules/users/dtos/disable-two-factor.dto.ts` (`password`, `code` XOR `recoveryCode`), `src/modules/users/dtos/reauthenticate-totp.dto.ts` (`password`, `code`), `VerifyLoginRecoveryDto` in `src/modules/auth/dtos/login-challenge.dto.ts`.
  - Errors & i18n: add `ErrorCode.TWO_FACTOR_ALREADY_ENABLED` (`error.twoFactor.alreadyEnabled`), `ErrorCode.TWO_FACTOR_NOT_ENABLED` (`error.twoFactor.notEnabled`), and `ErrorCode.TWO_FACTOR_SETUP_EXPIRED` (`error.twoFactor.setupExpired`) in `src/common/exceptions/error-code.enum.ts` and `src/i18n/{en,ar}/error.json`. Add `response.users.twoFactorSetupInitiated`, `recoveryCodesRetrieved`, `recoveryCodesRegenerated` in `src/i18n/{en,ar}/response.json`.
  - Users: import `TotpModule`; replace the legacy `two-factor` routes with `/users/me/2fa/*` (Section 8.1); `409 TWO_FACTOR_ALREADY_ENABLED` on enable request, `400 TWO_FACTOR_SETUP_EXPIRED` on confirm with missing/expired setup state, `409 TWO_FACTOR_NOT_ENABLED` on disable/regenerate when 2FA is disabled, `TWO_FACTOR_DISABLED` revocation on disable; `UsersService.deleteAccount` and the `setStatus` deleted path call `TotpService.removeAllForUser` and set `two_factor_enabled = false` in the soft-delete transaction.
  - Auth: import `TotpModule`; fail-closed check (Section 9.5); `LoginService.startLoginChallenge` without `OtpService`; `verifyLogin` and new `verifyLoginRecovery` with the transaction ordering of Section 9.8; `POST /auth/login/recovery` added to `CookieCsrfGuard.setsAuthCookie`; remove `AuthController.resendLogin`, `AuthService.resendLogin`, `LoginService.resendLogin`, `ResendLoginDto`.
  - Removal: `OTPTypeEnum.LOGIN_OTP`, `ENABLE_2FA`, `DISABLE_2FA`; `mail.OTP.LoginOtp`, `Enable2FA`, `Disable2FA`; `response.auth.loginResent`, `response.users.twoFactorEnableRequested`.
  - Migration: `src/infrastructure/database/migrations/1770000000004-ResetLegacyEmailOtpTwoFactor.ts` (Migration B in Section 6.1, `down()` throws).
  - Notifier: `src/modules/users/services/legacy-two-factor-reset-notifier.service.ts` (Section 9.9, enqueues with `jobId = legacy-reset:{userId}`).
- **Responsibilities & boundaries:** `UsersController`/`AuthController` validate DTOs and apply `@AuthThrottle`; `UserSecurityService` and `LoginService` orchestrate transactions; `TotpService` owns TOTP/recovery verification and counters; `AuthSessionIssuer` alone issues sessions; `SessionsService` fences revoked sessions post-commit; `MailProducer` sends notices post-commit.
- **Database changes:** `ResetLegacyEmailOtpTwoFactor` (data reset + transient `two_factor_legacy_reset_notices` table).
- **API contracts:** Sections 8.1 and 8.2 (breaking: legacy `two-factor` routes and the login resend endpoint removed).
- **Security considerations:** No tokens/cookies before the second factor; fail-closed on missing credential (no attempt increment); step update/recovery consumption committed with the session row; challenge consumed in `beforeActivation`; separate TOTP and recovery counters; soft-delete cleanup; generic `401` on public login credential failures; `400`/`409` on authenticated 2FA state errors; legacy-reset notice for downgraded users.
- **Deployment requirement:** Use a **stop-then-start deployment**: stop all old application instances → run `npm run migration:run` → start new application instances. Never run `ResetLegacyEmailOtpTwoFactor` while old instances still serve traffic, because an old instance handling a legacy Email-OTP 2FA enable after the reset would leave `two_factor_enabled = true` with no `user_totp_credentials` row. *Fallback if an old instance overlapped:* once all old instances are stopped, re-run the idempotent reset `UPDATE` (with `INSERT ... ON CONFLICT (user_id) DO NOTHING`) before starting the new instances.
- **Dependencies:** Stages 1–3.
- **Testing requirements:** All Section 12 items marked for Stage 4, specifically: enable/confirm/disable/regenerate/status integration tests; `409 TWO_FACTOR_ALREADY_ENABLED` on repeated enable request; `400 TWO_FACTOR_SETUP_EXPIRED` on confirm with missing/expired pending state; `409 TWO_FACTOR_NOT_ENABLED` on disable when 2FA is not enabled; TOTP login, same-step enrollment-to-login UX behavior, replay rejection, invalid/expired code, concurrent verify race; recovery-code login (sessions preserved, `recovery_used` notice with low-code warning); **fail-closed** login (`two_factor_enabled = true` with no credential row → `401`, no `LoginAttemptService` increment, error log with `userId` only, no challenge, no session) on `/auth/login`, `/auth/login/verify`, and `/auth/login/recovery`; **transaction ordering** (forced `createSessionWithin` failure leaves `last_used_step` unchanged and the challenge reusable; forced enrollment DB failure releases the pending state); **soft-delete cleanup** (rows removed, flag false); TOTP counter shared across `/auth/login/verify`, `/users/me/2fa/disable`, `/users/me/2fa/recovery-codes/regenerate` (and `matchedStep === last_used_step` replay does not increment); recovery counter independent of the TOTP lock; Origin validation on `/auth/login/recovery`; `ResetLegacyEmailOtpTwoFactor` migration test (reset + recorded set, users with credentials untouched, `down()` throws); notifier enqueues `legacy_reset` with `jobId = legacy-reset:{userId}` in `en`/`ar` (no duplicate job on re-enqueue), sets `notified_at`, is idempotent; Email-OTP regression (`CONFIRM_EMAIL`, `RESET_PASSWORD`, `UPDATE_EMAIL`).
- **Acceptance criteria:** Password-only login unchanged; TOTP login issues no session until TOTP/recovery succeeds; fail-closed verified; Email-OTP flows pass; removed routes return `404`; every commit in the PR builds and passes unit tests; full verification gate green.

### Stage 5 — Documentation, Cleanup & End-to-End Verification
- **Objective:** Update `docs/implementation/` status and `docs/auth-plan.md`, verify Swagger/i18n parity, and, once `two_factor_legacy_reset_notices` is fully drained in production, ship a cleanup migration that drops it and remove `LegacyTwoFactorResetNotifier`.
- **Existing files/modules affected:** `docs/implementation/README.md`, `docs/implementation/phase-01-login-2fa.md`, `docs/implementation/phase-05-email-change-2fa-enrollment.md`, `docs/auth-plan.md`.
- **Dependencies:** Stage 4 deployed; notice table drained.
- **Testing requirements:** `npm run build && npm run lint && npm test && npm run check:deploy-config && npm run test:integration && npm run test:migrations`.
- **Acceptance criteria:** Documentation matches the implemented contracts; all suites green.

---

## 12. Testing Strategy

1. **TOTP Generation & Verification (Unit, Stage 3):** Secret entropy/Base32 format, RFC 6238 test vectors (SHA1, 6 digits, 30 s), `otpauth://` URI `issuer`/`label`, QR data URL generation, `±1` step tolerance, out-of-window rejection (`±2` steps), **single-timestamp evaluation at a 30-second step boundary** (unit test with `vi.useFakeTimers` verifying `totp.validate` and `currentStep` use the same `now` and cannot straddle a boundary), and time-mocked same-step replay rejection via `last_used_step`.
2. **Secret Encryption & Lazy Re-encryption (Unit Stage 1/3, Integration Stage 4):** AES-256-GCM round-trip, multi-version decryption, tampered ciphertext/tag and wrong-`userId` AAD failures; a credential with `key_version = 1` while current is `2` is re-encrypted to `key_version = 2` on successful verification (same transaction, `updated_at` bumped); if the login transaction rolls back, the row keeps `key_version = 1`.
3. **Enable & Disable 2FA (Unit + Integration, Stage 4):** Password reauthentication required; `two_factor_enabled` stays `false` after `POST /users/me/2fa/enable/request`; **a second enable request when already enabled returns `409 TWO_FACTOR_ALREADY_ENABLED`**; **confirming with missing or expired pending state returns `400 TWO_FACTOR_SETUP_EXPIRED`**; invalid initial code releases the claim and persists nothing; forced DB failure during confirm releases (does not consume) the pending state and a retry succeeds; valid code enables 2FA atomically, returns 10 codes once, and enqueues `enabled`; **disable when 2FA is not enabled returns `409 TWO_FACTOR_NOT_ENABLED`**; disable requires password + TOTP or recovery code, deletes TOTP and recovery rows, revokes other sessions (`TWO_FACTOR_DISABLED`), fences Redis, keeps the current session, and enqueues `disabled`.
4. **Login with 2FA Enabled & Disabled (Integration, Stage 4):** Password-only users get an immediate session/cookie; TOTP users get `{ requiresVerification: true, challengeId, expiresAt }` with no session, JTI, or cookie; `/auth/login/verify` issues one session and refresh cookie; `/auth/login/recovery` consumes a code, preserves existing sessions, enqueues `recovery_used` (low-code warning when `remainingCodesCount <= 2`), and issues a session; `CookieCsrfGuard` enforces `Origin` on `/auth/login/recovery`.
5. **Fail-Closed Login (Unit + Integration, Stage 4):** `two_factor_enabled = true` with no `user_totp_credentials` row → `POST /auth/login` returns the generic `401 AUTH_INVALID_CREDENTIALS`, **does not increment `LoginAttemptService` failure counters**, creates no challenge or session, and logs `auth.two_factor_credential_missing` with `userId` only (no email/password); deleting the credential row between challenge creation and `/auth/login/verify` or `/auth/login/recovery` also yields `401` with no session.
6. **Transaction Ordering (Integration, Stage 4):** Forcing `createSessionWithin` to fail after a valid TOTP code leaves `last_used_step` unchanged, does not consume the challenge, and allows the same code to succeed on retry; forcing it to fail during recovery login leaves the recovery code unused; a `false` result from challenge `consume` in `beforeActivation` compensates the new session and returns no tokens.
7. **Invalid, Expired & Replayed TOTP (Integration, Stage 4):** Wrong code returns `400 OTP_INVALID` and keeps the challenge until the attempt cap; expired challenge returns `401 AUTH_CODE_INVALID`; **using the enrollment confirmation code to log in within the same 30-second step is rejected by `last_used_step`, while the next step `T+1` succeeds**; reusing an accepted code (same step) through a new challenge is rejected by `last_used_step`, and an older-step code after a newer accepted step is rejected.
8. **Challenge Reuse & Concurrency (Integration, Stage 4):** Two parallel `/auth/login/verify` requests with the same `challengeId` and valid code produce at most one session (`200` + `401`); two different challenges with the same code produce at most one session (row lock + `last_used_step`).
9. **Recovery Codes (Unit Stage 3 + Integration Stage 4):** Single-use consumption; concurrent double consumption (`200` + `401`); **normalization unit tests** (lowercase, hyphens, spaces, `I`/`L` → `1`, `O` → `0`, invalid length or alphabet rejected without DB lookup); status returns count only; regeneration invalidates all prior codes atomically.
10. **Rate Limiting & Brute Force (Integration, Stage 4):** Route throttles (`authOtpVerifyIp`, `authChallengeIdentifier`, `authSensitiveIdentifier`); **TOTP lock shared across `/auth/login/verify`, `PATCH /users/me/2fa/disable`, and `POST /users/me/2fa/recovery-codes/regenerate`** (failures on `/disable` with a valid access token lock `/auth/login/verify`); lock persists across freshly minted challenges; **replaying the already-accepted step (`matchedStep === last_used_step`) returns `400 OTP_INVALID` without incrementing the TOTP failure counter, whereas invalid codes and older-step replays (`matchedStep < last_used_step`) still increment it**; **a TOTP lock does not block `/auth/login/recovery`**, and a recovery lock does not block TOTP verification.
11. **Soft Delete Cleanup (Unit + Integration, Stage 4):** `DELETE /users/me` for a TOTP-enabled user removes `user_totp_credentials` and `user_recovery_codes` rows and sets `two_factor_enabled = false` in the same transaction; `UsersService.setStatus(userId, UserStatus.DELETED)` performs the same cleanup; a rolled-back soft delete leaves all rows intact.
12. **Migrations (Integration, Stages 2 & 4):** `AddTotpAndRecoveryCodes` — fresh and `synchronize()`-first parity with no `upQueries`, `down()` round-trip restoring the exact `user_sessions_reason_valid` list from `1770000000002`; `ResetLegacyEmailOtpTwoFactor` — users with `two_factor_enabled = true` and no credential are reset and recorded in `two_factor_legacy_reset_notices` (idempotent on re-run with `ON CONFLICT DO NOTHING`), users with a credential row are untouched, schema parity still empty, and `down()` throws.
13. **Legacy Reset Notifier (Integration, Stage 4):** Enqueues one `SEND_TWO_FACTOR_NOTICE` (`legacy_reset`) per pending row in the user's locale (`en`/`ar`) with `jobId = legacy-reset:{userId}`, **enqueueing twice for the same user results in a single queued job**, sets `notified_at`, skips non-active users (marked notified), does not resend on a second run, and two concurrent runs never double-send (`SKIP LOCKED`).
14. **Repository `updated_at` (Unit/Integration, Stage 2):** `updateLastUsedStepIfNewer` and the re-encryption path always change `updated_at`.
15. **Logging Redaction (Unit + Integration, Stages 1, 3, 4):** Spy on `AppLogger` / `stdout` to prove Base32 secrets, `otpauth://` URIs, QR data URLs, TOTP codes, and recovery codes never appear in logs.
16. **Email OTP Regression (Integration, Stage 4):** Signup (`CONFIRM_EMAIL`), password reset (`RESET_PASSWORD`), and email change (`UPDATE_EMAIL`) suites stay green; password reset leaves `two_factor_enabled` and TOTP rows untouched.

---

## 13. Risks and Backward Compatibility

- **Rolling-deploy window & stop-then-start requirement for Stage 4:** Running `ResetLegacyEmailOtpTwoFactor` while old application instances still serve traffic creates a race window: a user who enables Email-OTP 2FA on an old instance after the reset ends up with `two_factor_enabled = true` and no `user_totp_credentials` row, and is then locked out by the fail-closed login check. **Mitigation:** deploy Stage 4 as one PR (with ordered, independently buildable/testable commits) via a **stop-then-start** rollout: stop all old instances → run migrations → start new instances. **Fallback:** if any old instance remained live during migration, re-run the idempotent reset `UPDATE` (with `INSERT INTO two_factor_legacy_reset_notices ... ON CONFLICT (user_id) DO NOTHING`) after the last old instance is stopped, before starting new instances. If any drifted account reaches production later, resolve via the Section 9.5 support runbook after external identity verification.
- **Irreversible legacy reset migration:** `ResetLegacyEmailOtpTwoFactor.down()` throws by design; the previous `two_factor_enabled` values are discarded. Rolling back Stage 4 requires a forward fix, not a migration revert. Take a database backup before the Stage 4 release.
- **Security downgrade for legacy Email-OTP 2FA users:** Affected accounts become password-only until the user enrolls TOTP. Mitigation: the affected set is captured inside the migration transaction and each user receives a bilingual `legacy_reset` notice via `LegacyTwoFactorResetNotifier` (deduplicated with `jobId = legacy-reset:{userId}`). Monitor drain progress before the Stage 5 cleanup.
- **Intentional breaking API changes (Stage 4):** Legacy `two-factor` routes move to `/users/me/2fa/*`, the login resend endpoint is removed, the enable request returns `409 TWO_FACTOR_ALREADY_ENABLED` when already enabled, confirm with missing/expired setup returns `400 TWO_FACTOR_SETUP_EXPIRED`, disable when not enabled returns `409 TWO_FACTOR_NOT_ENABLED`, and disable requires `code` XOR `recoveryCode`. All references in `test/auth-http.int-spec.ts`, `auth.service.login.spec.ts`, `otp.service.spec.ts`, `user-security.service.spec.ts`, and `users.controller.spec.ts` are updated in the same PR.
- **Immediate login after enrollment:** Because enrollment confirmation stores the confirmed code's step in `last_used_step`, reusing that exact code to log in within the same 30-second window will fail; UI copy must advise waiting for the next code (Section 9.3).
- **`HashPurpose` rename (Stage 1):** Renaming `TWO_FACTOR_ENROLLMENT` → `TOTP_STATE` changes the HMAC input for pending Email-OTP enrollment keys, invalidating in-flight enrollments (at most `OTP_EXPIRATION_TIME`, 300 s) at deploy time. Users simply restart enrollment.
- **New required environment variable:** `TOTP_ENCRYPTION_KEYS` must be provisioned in every environment (including CI and `test/integration/setup.ts`) before Stage 1 deploys, or startup validation fails.
- **Node ESM / `nodenext` Interop:** Verify `otpauth` and `qrcode` imports under `"module": "nodenext"`, `unplugin-swc`, Vitest, and `oxlint --type-aware` during Stage 3.

---

## 14. Final Implementation Checklist

- [ ] **Stage 1:** Add `TOTP_ENCRYPTION_KEYS`, `TOTP_ENCRYPTION_KEY_CURRENT`, `TOTP_ISSUER`, `TOTP_WINDOW`, `TOTP_SETUP_TTL_SECONDS`, `TOTP_MAX_FAILED_ATTEMPTS`, `TOTP_LOCK_SECONDS`, `RECOVERY_CODE_MAX_FAILED_ATTEMPTS`, `RECOVERY_CODE_LOCK_SECONDS` to `src/config/env.schema.ts`, `.env.example`, `.env.test`, and test environments.
- [ ] **Stage 1:** Implement `EncryptionService` (AES-256-GCM, AAD, versioned keys, `needsReencryption`) in `CryptoModule`.
- [ ] **Stage 1:** Rename `HashPurpose.TWO_FACTOR_ENROLLMENT` → `TOTP_STATE` (update `UserSecurityService`), add `HashPurpose.RECOVERY_CODE`, extend `AppLogger` redaction rules.
- [ ] **Stage 2:** Create `user_totp_credentials` and `user_recovery_codes` entities/repositories (every `UPDATE` sets `updated_at = now()`), append `SessionRevokeReason.TWO_FACTOR_DISABLED`.
- [ ] **Stage 2:** Generate and verify the DDL-only migration `1770000000003-AddTotpAndRecoveryCodes` (exact previous `user_sessions_reason_valid` list from `1770000000002` + `'two_factor_disabled'`, parity + `down()` round-trip).
- [ ] **Stage 3:** Install `otpauth`, `qrcode`, `@types/qrcode`.
- [ ] **Stage 3:** Implement `TotpModule` (`TotpCryptoService` with single `now` timestamp per verification, `TotpService`) with `last_used_step` replay protection (no Redis replay key), lazy re-encryption, TOTP attempt counter inside `verifyUserTotp`/`verifyPendingCode` (`matchedStep === last_used_step` excluded from counter increments), and a **separate** recovery attempt counter inside `consumeRecoveryCode`.
- [ ] **Stage 3:** Add `MailJobName.SEND_TWO_FACTOR_NOTICE` with `enabled`, `disabled`, `recovery_used` (low-code warning `<= 2`), and **`legacy_reset`** variants, bilingual `en`/`ar` templates, and optional BullMQ `jobId` deduplication in `MailProducer`.
- [ ] **Stage 4:** Structure the single Stage 4 PR into the 5 ordered, independently buildable/testable commits (users 2FA → login refactor → Email-OTP 2FA removal → soft-delete cleanup → reset migration + notifier).
- [ ] **Stage 4:** Replace legacy `two-factor` routes with `/users/me/2fa/*` (`@AuthThrottle`, `@ResponseMessage`, `en`/`ar` keys), returning **`409 TWO_FACTOR_ALREADY_ENABLED`** on repeated enable request, **`400 TWO_FACTOR_SETUP_EXPIRED`** on confirm with missing/expired setup, **`409 TWO_FACTOR_NOT_ENABLED`** on disable/regenerate when 2FA is disabled, and `TWO_FACTOR_DISABLED` revocation on disable.
- [ ] **Stage 4:** Refactor `LoginService`/`AuthController`/`CookieCsrfGuard`: **fail-closed credential check** (no `LoginAttemptService` increment), TOTP verify and `/auth/login/recovery` with step update/recovery consumption inside the session transaction and challenge `consume` in `beforeActivation`; remove the login resend endpoint.
- [ ] **Stage 4:** **Soft-delete cleanup** in `UsersService.deleteAccount` and the `setStatus` deleted path (`TotpService.removeAllForUser` + `two_factor_enabled = false`).
- [ ] **Stage 4:** Remove `OTPTypeEnum.LOGIN_OTP`, `ENABLE_2FA`, `DISABLE_2FA`, their mail templates, `response.auth.loginResent`, `response.users.twoFactorEnableRequested`; add `ErrorCode.TWO_FACTOR_ALREADY_ENABLED`, `ErrorCode.TWO_FACTOR_NOT_ENABLED`, `ErrorCode.TWO_FACTOR_SETUP_EXPIRED` + `error.twoFactor.{alreadyEnabled, notEnabled, setupExpired}` (`en`/`ar`).
- [ ] **Stage 4:** Add the irreversible migration `1770000000004-ResetLegacyEmailOtpTwoFactor` (records affected users in `two_factor_legacy_reset_notices` with `ON CONFLICT DO NOTHING`, `down()` throws) and `LegacyTwoFactorResetNotifier` sending `legacy_reset` notices with `jobId = legacy-reset:{userId}`.
- [ ] **Stage 4:** Execute a **stop-then-start deployment** (back up database → stop all old instances → run migrations → start new instances; fallback: re-run idempotent reset `UPDATE` after last old instance stops).
- [ ] **Stage 4:** Add/update all Section 12 tests and verify `npm run build && npm run lint && npm test && npm run check:deploy-config && npm run test:integration && npm run test:migrations`.
- [ ] **Stage 5:** Update `docs/implementation/` and `docs/auth-plan.md`; after the notice table is drained, drop `two_factor_legacy_reset_notices` and remove the notifier.

---

## 15. Approved Decisions and Open Questions

### Approved Decisions

1. **TOTP-only 2FA (No Coexistence):** Email-OTP 2FA is completely replaced by TOTP. `OtpModule` remains strictly for signup (`CONFIRM_EMAIL`), password reset (`RESET_PASSWORD`), and email change (`UPDATE_EMAIL`). Legacy `two_factor_enabled = true` accounts without `user_totp_credentials` are reset to `false` by `ResetLegacyEmailOtpTwoFactor` in Stage 4 (deployed stop-then-start) and notified (`legacy_reset`).
2. **Libraries:** **`otpauth`** (zero dependencies, native Web Crypto, `validate()` returns integer `delta`) + **`qrcode`** (`@types/qrcode`).
3. **Session Revocation & Recovery-Code Behavior:**
   - **Disable 2FA:** Revoke all *other* active sessions with `SessionRevokeReason.TWO_FACTOR_DISABLED`, keeping the current session active.
   - **Recovery-Code Login:** Do **not** revoke sessions; enqueue a security notification email containing `remainingCodesCount` and a low-code warning when `remainingCodesCount <= 2`.
4. **Password Reset + 2FA:** `POST /auth/password-reset/confirm` keeps `users.two_factor_enabled` and TOTP credentials untouched.
5. **Security Notification Emails:** Notification-only bilingual (`en`/`ar`) emails via `MailModule` for 2FA enabled, 2FA disabled, recovery-code usage, and the one-off legacy reset.

### Open Questions

6. **Step-up for account-takeover paths (Recommended, requires approval):** When `two_factor_enabled = true`, should `POST /users/me/email-change/request` and `POST /auth/change-password` additionally require a valid TOTP code or recovery code (Section 9.10)? If approved, it is added to Stage 4 (or a follow-up stage) with `DTO` changes to `RequestEmailChangeDto` and `ChangePasswordDto` and the same `TotpService` attempt counters.
   - **Reviewer recommendation:** approve; also apply the same step-up rule to `DELETE /users/me`.
