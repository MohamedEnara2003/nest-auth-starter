# Refactoring Plan — NestJS Auth Starter (identity-and-access)

> **Repository Audited:** `nest-auth-starter` (`package.json:2`) — NodeNext ESM, NestJS 12 + Fastify 5, TypeORM 0.3 + PostgreSQL (`pg`), `ioredis` + BullMQ, `@nestjs/throttler`, `argon2`, `openid-client` v6, `nestjs-i18n`, `zod` v4, Vitest v4, `oxlint`.

---

## 1. Executive Summary

- **Overall production-readiness verdict:** **Ready with Fixes**
- **Scores (0–10):**
  - **Security:** `7.5 / 10`
  - **Code Quality:** `8.0 / 10`
  - **Architecture:** `8.0 / 10`
  - **Performance:** `7.0 / 10`
  - **Production Readiness:** `6.5 / 10`
- **Top 5 risks in one line each:**
  1. **Global rate-limit bypass (`F-01`):** Rotating `X-Device-Id` or `User-Agent` headers generates a fresh Redis bucket per request in `CustomThrottlerGuard.getGuestTracker()`, completely defeating global `short` (`15/10s`) and `default` (`100/60s`) IP rate limits.
  2. **Admin privilege escalation & stale role sessions (`F-02`):** Any `admin` can create/promote/demote/suspend/delete peer `admin` accounts via `AdminUsersService`, and changing a user's `role` neither revokes `user_sessions` nor invalidates Redis `auth:at:{sid}` entries.
  3. **Targeted email bombing on registered users (`F-03`):** `SignupService.signupStart`/`signupResend` bypass `OtpService` cooldowns when an email already exists, allowing attackers to dispatch up to 60–120 `AccountExists` / `PasswordReset` emails per hour to a single victim inbox across IPs.
  4. **Production-valid placeholder secrets (`F-05`) & lockout-resetting pepper rotation (`F-06`):** `.env.example` ships an all-zero 32-byte `TOTP_ENCRYPTION_KEYS` key and 32+ char placeholder secrets that pass `EnvSchema` in `NODE_ENV=production`, while rotating `HMAC_PEPPER_CURRENT` wipes active Redis brute-force lockouts and pending OTP/signup/OAuth state.
  5. **Unbounded 5-minute full-table session reconciliation (`F-08`):** `SessionMaintenanceService.reconcileAuthState()` scans every historical revoked/expired row across the entire 30-day `user_sessions` retention window on every replica every 5 minutes and rewrites `660s` Redis tombstones for dead sessions.

---

## 2. Findings Table

| ID | Severity | Category | Title | Location (file:line) | Confidence |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `F-01` | **High** | Security — Rate Limiting (Confirmed Bug) | Global `short` and `default` throttlers bypassed via `X-Device-Id` / `User-Agent` rotation | `src/common/guards/custom-throttler.guard.ts:33-65`, `src/infrastructure/throttler/custom-throttler.module.ts:80-92` | High |
| `F-02` | **High** | Security — Access Control & Sessions (Confirmed Bug) | Horizontal/vertical `admin` privilege escalation and missing session revocation on role change | `src/modules/iam/users/services/admin-users.service.ts:68-76, 139-177, 215-223` | High |
| `F-03` | **High** | Security — Anti-Abuse & Mail (Confirmed Bug) | Unbounded per-victim email bombing on existing accounts in `signupStart`/`signupResend` and `requestPasswordReset` | `src/modules/iam/auth/services/signup.service.ts:68-102`, `src/modules/iam/auth/services/password-management.service.ts:74-130` | High |
| `F-04` | **Medium** | Security — Authentication (Risk) | Authenticated step-up password verification lacks brute-force counter, lockout, and session revocation | `src/modules/iam/credentials/services/credential-verification.service.ts:13-22`, `src/modules/iam/auth/services/password-management.service.ts:277-281` | High |
| `F-05` | **Medium** | Security — Secrets & Config (Risk) | `.env.example` placeholder secrets (including all-zero AES-256-GCM key) pass `EnvSchema` in `NODE_ENV=production` | `.env.example:35-39, 138`, `src/config/env.schema.ts:207-246, 344-350` | High |
| `F-06` | **Medium** | Security — Key Rotation & State (Confirmed Bug) | Rotating `HMAC_PEPPER_CURRENT` resets active OTP/TOTP/Recovery lockouts and invalidates in-flight OTPs, signup cookies, and OAuth states | `src/modules/iam/otp/otp.service.ts:169-194`, `src/modules/iam/auth/services/signup.service.ts:130-176`, `src/modules/iam/totp/services/totp.service.ts:621-655` | High |
| `F-07` | **Medium** | Security & Reliability — Logging (Confirmed Bug) | Plaintext email PII logged in `SmtpMailProvider`, synchronous crash in `LogFileWriter.write`, and cycle overflow in `redactValue` | `src/infrastructure/mail/providers/smtp-mail.provider.ts:55`, `src/common/logger/log-file-writer.service.ts:24-29`, `src/common/utils/redact.util.ts:65-90` | High |
| `F-08` | **Medium** | Performance & Scalability — DB Maintenance (Confirmed Bug) | `reconcileAuthState()` scans 30 days of historical sessions every 5m across all replicas; `password_reset_tokens` never pruned | `src/modules/iam/sessions/services/session-maintenance.service.ts:19-68`, `src/modules/iam/credentials/entities/password-reset-token.entity.ts:5-15` | High |
| `F-09` | **Medium** | Performance & Security — DB Queries & Pool (Confirmed Bug / Risk) | Unescaped `ILIKE` wildcards, missing `users("created_at", "id")` index & `timeoutMs`, and unconfigured `pg` connection pool limits | `src/modules/iam/users/repositories/user.repository.ts:68-92`, `src/modules/iam/users/entities/user.entity.ts:12-18`, `src/infrastructure/database/data-source.ts:4-15` | High |
| `F-10` | **Medium** | Security & API Contract — Error Semantics (Confirmed Bug) | `CustomThrottlerGuard` drops `Retry-After` metadata on `429` responses; `Argon2Service` throws raw NestJS `HttpException` | `src/common/guards/custom-throttler.guard.ts:38-43`, `src/infrastructure/crypto/services/argon2.service.ts:47, 102-106` | High |
| `F-11` | **Medium** | Clean Architecture & CSRF — Guard Design (Risk) | `CookieCsrfGuard` hardcodes route suffix strings instead of endpoint metadata and re-parses `CORS_ORIGINS` per request | `src/modules/iam/auth/guards/cookie-csrf.guard.ts:33-35, 50-73` | High |
| `F-12` | **Medium** | Production Readiness — Build, Lint & CI (Risk) | Missing `Dockerfile` and CI workflow, permissive `.oxlintrc.json` (`no-explicit-any: off`), and `tsc` excluding test suites | `.oxlintrc.json:3-6`, `tsconfig.json:30-31`, `package.json:9-33`, `.dockerignore:1-13` | High |
| `F-13` | **Low** | Reliability — Timers & Queue Config (Confirmed Bug) | Uncleaned `setTimeout` handle in `HealthService.withTimeout` and missing production `REDIS_URL` guard in BullMQ config | `src/modules/health/health.service.ts:18-24`, `src/infrastructure/queue/queue.config.ts:12-22` | High |
| `F-14` | **Low** | Clean Architecture — Template Reusability & Multi-Tenancy (Suggestion) | Hardcoded starter cookie/URL constants, Google-coupled OAuth wiring, mixed Arabic/English comments, and no claims-contributor seam | `src/config/env.schema.ts:781-788`, `src/modules/iam/auth/services/password-management.service.ts:116`, `src/modules/iam/auth/services/auth-session-issuer.service.ts:52-77`, `src/infrastructure/crypto/services/argon2.service.ts:40-79` | High |
| `F-15` | **Low** | Production Readiness — Test Coverage & Parity (Risk) | `app.e2e-spec.ts` duplicates `main.ts` bootstrap partially (omitting CORS, `bodyLimit`, trustProxy) and `AdminUsersController` lacks HTTP integration tests | `test/app.e2e-spec.ts:25-59`, `src/main.ts:39-145` | High |

---

## 3. Detailed Findings

### [F-01] Global `short` and `default` throttlers bypassed via `X-Device-Id` / `User-Agent` rotation
- **Severity / Category / OWASP ref:** **High** (Confirmed Bug, Confidence: High) / Authentication Security — Rate Limiting / **OWASP ASVS v4.0.3 V1.11.2, V2.2.1**; **OWASP Top 10 A04:2021 Insecure Design, A07:2021 Identification and Authentication Failures**
- **Location:** `src/common/guards/custom-throttler.guard.ts:33-36, 49-65` and `src/infrastructure/throttler/custom-throttler.module.ts:80-92`
- **Problem:** While named `auth*Ip` throttlers explicitly pass `ipTracker`, the global `short` (`15/10s`) and `default` (`100/60s`) throttlers omit `getTracker` (`custom-throttler.module.ts:80-92`), falling back to `CustomThrottlerGuard.getGuestTracker()`. `getGuestTracker()` hashes client-controlled `X-Device-Id` (or `deviceId` cookie) and `User-Agent` headers into the Redis rate-limit key:
  ```ts
  // src/common/guards/custom-throttler.guard.ts:49-65
  private getGuestTracker(req: FastifyRequest): string {
    const device = extractDeviceInfo(req);
    const deviceFingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          deviceId: device.deviceId ?? '',
          userAgent: device.userAgent,
          browser: device.browser,
          operatingSystem: device.operatingSystem,
          deviceType: device.deviceType,
        }),
      )
      .digest('hex');
    const ip = device.ipAddress || UNKNOWN_IP_FALLBACK;

    return `guest:${ip}:${deviceFingerprint}`;
  }
  ```
- **Impact:** Any unauthenticated attacker on a single IP can send a random 8–128 char alphanumeric `X-Device-Id` or vary `User-Agent` on every request, creating a brand-new Redis sliding-window ZSET (`throttler:short:hits:guest:<ip>:<hash>`) per request. This completely bypasses global burst (`short`) and sustained (`default`) rate limits on every endpoint that does not attach a dedicated `@AuthThrottle` (including `/api/v1/health/ready` DB+Redis probes, Swagger endpoints, and any public/business endpoints added by downstream apps cloning this starter), while also polluting Redis memory with millions of unique ZSET keys until TTL expiry.
- **Recommended fix:** Key unauthenticated guest throttling strictly by normalized IP (`normalizeIp(req.ip)`), never by client-supplied headers (`X-Device-Id`, `User-Agent`, cookies).
  ```ts
  // src/common/guards/custom-throttler.guard.ts
  private getGuestTracker(req: FastifyRequest): string {
    const ip = normalizeIp(req.ip ?? '') || UNKNOWN_IP_FALLBACK;
    return `guest:${ip}`;
  }
  ```
- **Effort:** `S`

---

### [F-02] Horizontal/vertical `admin` privilege escalation and missing session revocation on role change
- **Severity / Category / OWASP ref:** **High** (Confirmed Bug, Confidence: High) / Authentication Security — Access Control & Session Management / **OWASP ASVS v4.0.3 V4.1.3, V4.2.1, V3.3.2**; **OWASP Top 10 A01:2021 Broken Access Control**
- **Location:** `src/modules/iam/users/services/admin-users.service.ts:68-76, 139-177, 215-223` and `src/modules/iam/users/controllers/admin-users.controller.ts:41-106`
- **Problem:** Three privilege-boundary and session-lifecycle defects exist in `AdminUsersService`:
  1. `AdminController('users')` permits both `SystemRoleEnum.ADMIN` and `SystemRoleEnum.SUPER_ADMIN`. `create()` and `update()` check `ADMIN_ASSIGNABLE_ROLES` (`['admin', 'user']`) without checking the **caller's** role (`actor.role`), allowing a regular `admin` to mint unlimited new `admin` accounts, promote `user` -> `admin`, or demote/suspend/delete peer `admin` accounts (`update` and `remove` only guard `target.role === SystemRoleEnum.SUPER_ADMIN`).
  2. `update()` does not block `id === actorId`, allowing an admin to demote or suspend themselves unintentionally or maliciously.
  3. `update()` only revokes sessions when `dto.status === UserStatus.SUSPENDED` (`lines 166-177`). When `dto.role` changes (e.g., demoting a rogue `admin` to `user`), active `user_sessions` and Redis `auth:at:{sid}` entries remain valid; existing RS256 access tokens retain `role: 'admin'` until expiry (`10m`), and refresh rotation stays alive.
  ```ts
  // src/modules/iam/users/services/admin-users.service.ts:148-177
  if (target.role === SystemRoleEnum.SUPER_ADMIN) {
    throw AppException.forbidden();
  }
  if (dto.role !== undefined && !ADMIN_ASSIGNABLE_ROLES.includes(dto.role)) {
    throw AppException.forbidden();
  }
  // ...
  if (dto.status === UserStatus.SUSPENDED) {
    const revokedIds =
      await this.sessionsService.revokeUserSessionsInTransaction(
        id,
        SessionRevokeReason.ACCOUNT_SUSPENDED,
        entityManager,
      );
    // Redis revocation only runs for SUSPENDED — never when dto.role !== target.role!
  }
  ```
- **Impact:** A single compromised `admin` account can laterally wipe out or suspend every other `admin` on the platform and mint persistent backdoor `admin` accounts. Conversely, when a `super_admin` demotes a compromised `admin` to `user`, the attacker retains full `admin` API access for up to 10 minutes on existing access tokens and retains unrevoked refresh sessions.
- **Recommended fix:** Pass `actor: AuthenticatedUser` from `AdminUsersController` into `AdminUsersService.create/update/remove`, restrict any creation/modification/deletion involving `SystemRoleEnum.ADMIN` strictly to `actor.role === SystemRoleEnum.SUPER_ADMIN`, block self-mutation (`id === actor.userId`), lock the target user row inside the transaction (`SELECT ... FOR UPDATE`), and revoke all sessions in PostgreSQL + Redis whenever `roleChanged || statusSuspended`.
  ```ts
  // src/modules/iam/users/services/admin-users.service.ts
  private assertActorCanManageTargetAndRole(
    actor: AuthenticatedUser,
    targetRole: SystemRoleEnum | null,
    nextRole?: SystemRoleEnum,
    targetUserId?: string,
  ): void {
    if (targetUserId && targetUserId === actor.userId) {
      throw AppException.forbidden();
    }
    if (
      targetRole === SystemRoleEnum.SUPER_ADMIN ||
      nextRole === SystemRoleEnum.SUPER_ADMIN
    ) {
      throw AppException.forbidden();
    }
    const touchesAdminRole =
      targetRole === SystemRoleEnum.ADMIN || nextRole === SystemRoleEnum.ADMIN;
    if (touchesAdminRole && actor.role !== SystemRoleEnum.SUPER_ADMIN) {
      throw AppException.forbidden();
    }
  }
  ```
  Inside `update()`'s transaction, lock `userRepo` with `pessimistic_write`, compute `const roleChanged = dto.role !== undefined && dto.role !== lockedTarget.role;`, and trigger `revokeUserSessionsInTransaction` + `afterCommit(() => void this.sessionsService.writeRevocationState(revokedIds))` when `dto.status === UserStatus.SUSPENDED || roleChanged` (adding `SessionRevokeReason.ROLE_CHANGED` via migration).
- **Effort:** `M`

---

### [F-03] Unbounded per-victim email bombing on existing accounts in `signupStart`/`signupResend` and `requestPasswordReset`
- **Severity / Category / OWASP ref:** **High** (Confirmed Bug, Confidence: High) / Authentication Security — Anti-Abuse & Mail / **OWASP ASVS v4.0.3 V2.2.1, V2.5.1**; **OWASP Top 10 A04:2021 Insecure Design**
- **Location:** `src/modules/iam/auth/services/signup.service.ts:68-91, 100-102` and `src/modules/iam/auth/services/password-management.service.ts:74-130`
- **Problem:** When `signupStart()` is called for an **unregistered** email, `OtpService.requestOTP()` enforces a `60s` Redis cooldown (`SHORT_COOLDOWN_TIME`) and a `5/hour` cap (`MAX_RESEND_COUNT`). However, when `user` **already exists**, `signupStart()` bypasses `OtpService` completely and unconditionally enqueues an `AccountExists` email on every request (`signupResend` delegates directly to `signupStart`):
  ```ts
  // src/modules/iam/auth/services/signup.service.ts:68-91
  const user = await this.usersService.findByNormalizedEmail(normalizedEmail);
  if (!user) {
    try {
      await this.otpService.requestOTP(normalizedEmail, OTPTypeEnum.CONFIRM_EMAIL);
    } catch (error) {
      if (!(error instanceof AppException) || error.code !== ErrorCode.RATE_LIMITED) {
        throw error;
      }
    }
    return { status: 'sent' as const, cooldownMs: 0 };
  }

  await this.mailProducer.enqueueAccountExistsEmail({
    email: normalizedEmail,
    userName: user.displayName ?? undefined,
  });
  return { status: 'sent' as const, cooldownMs: 0 };
  ```
  Similarly, `PasswordManagementService.requestPasswordReset()` (`password-management.service.ts:74-130`) rotates DB reset tokens and dispatches an email on every hit without a per-recipient Redis cooldown or hourly cap, bounded only by `authPasswordResetIdentifier` (`5` per `5m` = **60 reset emails/hour** per victim address if an attacker rotates IPs).
- **Impact:** Using a small proxy pool (`>6` IPs), an attacker can bombard any registered user with **60 `AccountExists` emails/hour** via `/auth/signup/start` plus **60 reset emails/hour** via `/auth/password-reset/request` (**120 emails/hour per victim**), harassing users, burning SMTP/SES quota, and triggering spam-trap/bounce blacklisting of the sender domain. Furthermore, skipping Redis in the `user` branch creates a subtle Redis-vs-BullMQ timing differential despite the `200ms` floor under load.
- **Recommended fix:** Enforce the exact same atomic Redis cooldown (`60s`) and hourly dispatch cap (`5/hour`) via a shared `MailDispatchRateLimiter` (or `OtpService` cooldown Lua script) **before** enqueueing `AccountExists` or `PasswordReset` emails, silently returning `{ status: 'sent', cooldownMs: 0 }` / `{ accepted: true }` when rate-limited to preserve enumeration resistance.
  ```ts
  // src/modules/iam/auth/services/signup.service.ts
  if (user) {
    const allowed = await this.otpService.tryAcquireNoticeSlot(
      normalizedEmail,
      OTPTypeEnum.ACCOUNT_EXISTS_NOTICE,
    );
    if (allowed) {
      await this.mailProducer.enqueueAccountExistsEmail({
        email: normalizedEmail,
        userName: user.displayName ?? undefined,
        lang: user.locale as SupportedLanguage,
      });
    }
    return { status: 'sent' as const, cooldownMs: 0 };
  }
  ```
- **Effort:** `S`

---

### [F-04] Authenticated step-up password verification lacks brute-force counter, lockout, and session revocation
- **Severity / Category / OWASP ref:** **Medium** (Security Risk, Confidence: High) / Authentication Security — Step-Up Re-Authentication / **OWASP ASVS v4.0.3 V2.1.10, V2.2.1**; **OWASP Top 10 A07:2021 Identification and Authentication Failures**
- **Location:** `src/modules/iam/credentials/services/credential-verification.service.ts:13-22`, `src/modules/iam/auth/services/password-management.service.ts:277-281`, `src/modules/iam/users/services/user-security.service.ts:90-92, 168-170, 213-215`
- **Problem:** While primary login uses `LoginAttemptService` (exponential Redis lockout + `LOGIN_LOCKED` audit event), authenticated step-up password checks (`POST /auth/change-password`, `POST /users/me/2fa/totp/setup`, `POST /users/me/2fa/disable`, `POST /users/me/2fa/recovery-codes/regenerate`, `POST /users/me/email/change-request`, `DELETE /users/me/oauth/:provider`) call `CredentialVerificationService.verifyPassword()`, which has zero failure tracking, zero lockout, and emits no failure audit event on wrong `currentPassword`:
  ```ts
  // src/modules/iam/credentials/services/credential-verification.service.ts:13-22
  async verifyPassword(
    userId: string,
    password: string,
  ): Promise<UserCredentialEntity | null> {
    const credential = await this.credentials.findByUserId(userId);
    if (!credential) return null;

    const { valid } = await this.hashing.verifyCredential(password, credential);
    return valid ? credential : null;
  }
  ```
- **Impact:** An attacker with temporary access to an unlocked browser or a stolen `10m` access token can continuously guess `currentPassword` across multiple step-up endpoints (`5` per `5m` per endpoint via `authSensitiveIdentifier`, or `60/hr` continuously across session refreshes) with no cumulative lockout, no `STEP_UP_FAILED` audit trail, and no defensive session termination.
- **Recommended fix:** Add a Redis-backed per-user step-up failure counter in `CredentialVerificationService` (reusing `ATTEMPT_COUNTER_SCRIPTS`). After `STEP_UP_MAX_FAILED_ATTEMPTS` (default `5`), lock step-up verification for `900s` (`429 RATE_LIMITED` with `Retry-After`) or revoke the offending `sessionId` and emit a `WARN` security audit event.
  ```ts
  // src/modules/iam/credentials/services/credential-verification.service.ts
  async verifyPasswordOrThrow(
    userId: string,
    password: string,
    flow: string,
  ): Promise<UserCredentialEntity> {
    await this.stepUpAttempts.assertNotLocked(userId, flow);
    const credential = await this.credentials.findByUserId(userId);
    const valid = credential
      ? (await this.hashing.verifyCredential(password, credential)).valid
      : false;

    if (!valid || !credential) {
      throw await this.stepUpAttempts.recordFailure(userId, flow);
    }
    await this.stepUpAttempts.reset(userId);
    return credential;
  }
  ```
- **Effort:** `M`

---

### [F-05] `.env.example` placeholder secrets (including all-zero AES-256-GCM key) pass `EnvSchema` in `NODE_ENV=production`
- **Severity / Category / OWASP ref:** **Medium** (Security Risk, Confidence: High) / Authentication Security — Secrets & Config / **OWASP ASVS v4.0.3 V2.10.4, V6.4.1, V14.1.1**; **OWASP Top 10 A02:2021 Cryptographic Failures, A05:2021 Security Misconfiguration**
- **Location:** `.env.example:35-39, 138` and `src/config/env.schema.ts:207-246, 344-350, 560-774`
- **Problem:** Because this repository is cloned as a starter template, developers routinely initialize `.env` from `.env.example`. Three cryptographic secrets in `.env.example` are formatted to satisfy all length and hex rules in `env.schema.ts`, including in `NODE_ENV=production`:
  ```dotenv
  # .env.example:35-39, 138
  HMAC_PEPPERS={"1":"replace-with-a-random-pepper-of-at-least-32-chars"}
  TOTP_ENCRYPTION_KEYS={"1":"0000000000000000000000000000000000000000000000000000000000000000"}
  COOKIE_SECRET=replace-with-a-strong-32-character-cookie-secret
  ```
  `PeppersRecordSchema` only checks `.min(32)`, `TotpKeysRecordSchema` only checks `parseTotpEncryptionKey(value) !== null` (32 bytes), and `secret('COOKIE_SECRET')` only checks `.min(32)`. None reject known `.env.example` placeholders or low-entropy/all-zero keys in production. Additionally, `.env.example:157` sets `GOOGLE_CALLBACK_URL=http://localhost:3001/api/v1/auth/oauth/google/callback` (port `3001` instead of backend `PORT=3000`).
- **Impact:** A downstream team deploying a cloned app that forgets to override `TOTP_ENCRYPTION_KEYS`, `HMAC_PEPPERS`, or `COOKIE_SECRET` will pass startup validation in `NODE_ENV=production` while encrypting every user's 2FA TOTP secret with a publicly known all-zero AES-256-GCM key and hashing OTPs/refresh tokens/reset tokens with a public GitHub string.
- **Recommended fix:** Leave secret values blank or invalid in `.env.example` (with a `scripts/generate-dev-secrets` helper) **and** add a production `superRefine` guard in `src/config/env.schema.ts` rejecting known placeholders (`replace-with-`, `example`, `changeme`) and all-identical-byte keys (`Buffer.every((b) => b === buf[0])`).
  ```ts
  // src/config/env.schema.ts (inside production superRefine)
  const PLACEHOLDER_RE = /(replace-with-|changeme|example|0{16,})/i;
  for (const [ver, pepper] of Object.entries(data.HMAC_PEPPERS)) {
    if (PLACEHOLDER_RE.test(pepper)) {
      ctx.addIssue({
        code: 'custom',
        path: ['HMAC_PEPPERS', ver],
        message: 'Production HMAC_PEPPERS must not contain placeholder or zero-entropy values',
      });
    }
  }
  for (const [ver, rawKey] of Object.entries(data.TOTP_ENCRYPTION_KEYS)) {
    const keyBuf = parseTotpEncryptionKey(rawKey);
    if (!keyBuf || keyBuf.every((byte) => byte === keyBuf[0]) || PLACEHOLDER_RE.test(rawKey)) {
      ctx.addIssue({
        code: 'custom',
        path: ['TOTP_ENCRYPTION_KEYS', ver],
        message: 'Production TOTP_ENCRYPTION_KEYS must use high-entropy random 32-byte keys',
      });
    }
  }
  if (PLACEHOLDER_RE.test(data.COOKIE_SECRET)) {
    ctx.addIssue({
      code: 'custom',
      path: ['COOKIE_SECRET'],
      message: 'Production COOKIE_SECRET must not use the .env.example placeholder',
    });
  }
  ```
- **Effort:** `S`

---

### [F-06] Rotating `HMAC_PEPPER_CURRENT` resets active OTP/TOTP/Recovery lockouts and invalidates in-flight OTPs, signup cookies, and OAuth states
- **Severity / Category / OWASP ref:** **Medium** (Confirmed Bug, Confidence: High) / Authentication Security — Key Rotation & Brute-Force Protection / **OWASP ASVS v4.0.3 V6.4.2, V2.2.1**; **OWASP Top 10 A02:2021 Cryptographic Failures**
- **Location:** `src/modules/iam/otp/otp.service.ts:169-194`, `src/modules/iam/auth/services/signup.service.ts:130-132, 170-176`, `src/modules/iam/oauth/services/oauth-state.service.ts:246-259`, `src/modules/iam/totp/services/totp.service.ts:621-655`, `src/modules/iam/auth/services/login-attempt.service.ts:95-106`
- **Problem:** PostgreSQL credentials (`user_credentials`, `user_sessions`, `password_reset_tokens`, `user_recovery_codes`) properly support seamless `HMAC_PEPPERS` rotation via `pepper_version` or `pepperService.hashForAllVersions()`. However, Redis key derivation in `OtpService`, `SignupService`, `OAuthStateService`, `TotpService`, and `LoginAttemptService` calls `pepperService.hash(...)` (which uses **only** `HMAC_PEPPER_CURRENT`):
  ```ts
  // src/modules/iam/otp/otp.service.ts:169-174
  const id = this.pepperService
    .hash(HashPurpose.OTP, `${normalizedEmail}:${type}${scope}`)
    .hash.toString('hex');
  const build = (suffix: string) =>
    this.cache.buildKey(`{${id}}:${suffix}`, REDIS_PREFIXES.OTP);
  ```
  ```ts
  // src/modules/iam/auth/services/signup.service.ts:170-176
  const tokenHash = this.pepperService
    .hash(HashPurpose.SIGNUP_TOKEN, signupToken)
    .hash.toString('hex');
  const signupData = await this.cache.get<SignupTokenMetadata>(
    tokenHash,
    REDIS_PREFIXES.SIGNUP_TOKEN,
  );
  ```
- **Impact:** Deploying a routine `HMAC_PEPPER_CURRENT` bump (e.g., `1 -> 2`):
  1. Immediately orphans all active Redis lock keys (`otp:{id}:lock`, `auth:{digest}:totp-lock`, `auth:{digest}:recovery-lock`, `auth:{digest}:login-lock`), granting locked-out brute-force attackers a fresh attempt budget.
  2. Breaks every in-flight signup OTP (`5m`), `__Host-signup_token` cookie (`15m`), TOTP enrollment (`10m`), and OAuth authorization/handoff flow (`5m`), causing sudden `400`/`401` errors during rolling deployments (especially when old and new pods run side-by-side with different `HMAC_PEPPER_CURRENT` values!).
- **Recommended fix:**
  1. For **ephemeral lookup tokens** (`SignupService`, `OAuthStateService`), either prefix the issued cookie/state with `<pepperVersion>.` or iterate `pepperService.hashForAllVersions()` when claiming/consuming in Redis.
  2. For **per-identifier/per-user Redis rate-limit & lockout keys** (`OtpService`, `TotpService`, `LoginAttemptService`), check `LOCK_TTL` across `hashForAllVersions()` (or derive Redis key namespaces from a dedicated non-rotated `REDIS_KEY_HMAC_SECRET` / version `1` anchor) so rolling deployments never split counters across pods or clear active lockouts.
  ```ts
  // Example multi-version lookup for __Host-signup_token in SignupService
  private async findAndClaimSignupToken(rawToken: string): Promise<{ key: string; data: SignupTokenMetadata } | null> {
    for (const candidate of this.pepperService.hashForAllVersions(HashPurpose.SIGNUP_TOKEN, rawToken)) {
      const keyHex = candidate.toString('hex');
      const data = await this.cache.get<SignupTokenMetadata>(keyHex, REDIS_PREFIXES.SIGNUP_TOKEN);
      if (data) return { key: keyHex, data };
    }
    return null;
  }
  ```
- **Effort:** `M`

---

### [F-07] Plaintext email PII logged in `SmtpMailProvider`, synchronous crash in `LogFileWriter.write`, and cycle overflow in `redactValue`
- **Severity / Category / OWASP ref:** **Medium** (Confirmed Bug, Confidence: High) / Audit & Observability — PII Redaction & Resilience / **OWASP ASVS v4.0.3 V7.1.1, V7.4.1**; **OWASP Top 10 A09:2021 Security Logging and Monitoring Failures**
- **Location:** `src/infrastructure/mail/providers/smtp-mail.provider.ts:55`, `src/common/logger/log-file-writer.service.ts:24-29`, `src/common/utils/redact.util.ts:65-90`
- **Problem:**
  1. **PII Leak:** `MailService` carefully logs `recipientHash: hashMailRecipient(email)` (`mail.service.ts:40`), but the production `SmtpMailProvider` logs the raw recipient email address in plaintext on every sent message (`redactString` does not redact email addresses):
     ```ts
     // src/infrastructure/mail/providers/smtp-mail.provider.ts:55
     this.logger.log(`SMTP email sent to ${to.email}`);
     ```
  2. **Logger DoS on Disk Error:** `LogFileWriter.write()` (`log-file-writer.service.ts:24-29`) re-throws any prior stream error (`ENOSPC`, permission denied) synchronously on every `AppLogger` call—including inside `AllExceptionFilter.catch()`, causing unhandled exceptions in the exception filter itself:
     ```ts
     // src/common/logger/log-file-writer.service.ts:24-29
     write(formatted: string): void {
       if (this.streamError) {
         throw this.streamError;
       }
       this.stream?.write(`${formatted}\n`);
     }
     ```
  3. **Stack Overflow on Circular Context:** `redactValue()` (`redact.util.ts:65-90`) recursively traverses plain objects/arrays without a `WeakSet` visited guard or `Error`/`Date`/`Buffer` fast-path; passing a context object with circular references (common in HTTP client / Nodemailer / Socket errors) throws `RangeError: Maximum call stack size exceeded`.
- **Impact:** Every user email address is persisted in plaintext to stdout and `LOG_FILE_PATH` in production (GDPR / ASVS V7.1.1 violation), while a full log disk (`ENOSPC`) turns every subsequent API request into a failed response.
- **Recommended fix:** Remove `${to.email}` from `SmtpMailProvider` (relying on `MailService`'s hashed `mail.sent` event or `hashMailRecipient(to.email)`), degrade `LogFileWriter.write()` gracefully to `process.stderr` instead of throwing during request handling, and add a `WeakSet` cycle guard to `redactValue()`:
  ```ts
  // src/infrastructure/mail/providers/smtp-mail.provider.ts:55
  this.logger.debug('SMTP transport accepted message', {
    recipientHash: hashMailRecipient(to.email),
  });

  // src/common/logger/log-file-writer.service.ts:24-29
  write(formatted: string): void {
    if (this.streamError || !this.stream?.writable) {
      return; // stdout/stderr already received the log line in AppLogger.write()
    }
    this.stream.write(`${formatted}\n`);
  }

  // src/common/utils/redact.util.ts
  export function redactValue(obj: unknown, seen = new WeakSet<object>()): unknown {
    if (obj === null || obj === undefined) return obj;
    if (typeof obj === 'string') return redactString(obj);
    if (typeof obj !== 'object') return obj;
    if (obj instanceof Date) return obj.toISOString();
    if (Buffer.isBuffer(obj)) return '***REDACTED_BUFFER***';
    if (seen.has(obj)) return '[Circular]';
    seen.add(obj);
    if (Array.isArray(obj)) return obj.map((item) => redactValue(item, seen));
    const redacted: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      redacted[key] = isSensitiveKey(key) ? '***REDACTED***' : redactValue(value, seen);
    }
    return redacted;
  }
  ```
- **Effort:** `S`

---

### [F-08] `reconcileAuthState()` scans 30 days of historical sessions every 5m across all replicas; `password_reset_tokens` never pruned
- **Severity / Category / OWASP ref:** **Medium** (Confirmed Bug, Confidence: High) / Performance & Scalability — DB Maintenance & Horizontal Scaling
- **Location:** `src/modules/iam/sessions/services/session-maintenance.service.ts:19-68` and `src/modules/iam/credentials/entities/password-reset-token.entity.ts:5-15`
- **Problem:**
  1. `reconcileAuthState()` runs every 5 minutes (`@Cron(CronExpression.EVERY_5_MINUTES)`) to ensure revoked/expired sessions have Redis revocation tombstones (`auth:revoked:{sid}`, TTL `660s` = `JWT_ACCESS_TTL_SECONDS + 60`). However, its `WHERE` clause has **no lower time bound**:
     ```ts
     // src/modules/iam/sessions/services/session-maintenance.service.ts:23-36
     const query = this.sessionRepo
       .createQueryBuilder('session')
       .where(
         'session.revokedAt IS NOT NULL OR session.expiresAt <= :now OR session.absoluteExpiresAt <= :now',
         { now },
       )
       .orderBy('session.id', 'ASC')
       .take(100);
     // ...
     await this.revocationWriter.revokeMany(sessions.map(({ id }) => id));
     ```
     Because `cleanupExpiredSessions()` retains dead sessions for `SESSION_RETENTION_DAYS` (`30` days), `reconcileAuthState()` paginates through **30 days of dead sessions** every 5 minutes, issuing thousands of `SELECT` batches and rewriting `660s` Redis fences for sessions whose `10m` access tokens expired weeks ago!
  2. `cleanupExpiredSessions()` (`lines 48-66`) also calls `revocationWriter.revokeMany(sessionIds)` for 30-day-old sessions and runs without a Redis distributed lock or `FOR UPDATE SKIP LOCKED`, so `N` horizontal replicas execute identical table scans and deletes concurrently.
  3. `password_reset_tokens` has **no** scheduled cleanup job anywhere in `src/`, accumulating consumed and expired rows forever.
- **Impact:** At moderate scale (`500k` historical sessions over 30 days across `4` API pods), `reconcileAuthState()` executes `20,000` PostgreSQL queries and `4,000,000` Redis pipeline commands **every 5 minutes**, saturating DB IOPS and Redis CPU.
- **Recommended fix:**
  1. Bound `reconcileAuthState()` strictly to sessions whose revocation/expiry occurred within the active access-token lifetime window (`now - (JWT_ACCESS_TTL_SECONDS + 120)s`), selecting only `session.id` (`select(['session.id'])`).
  2. Remove the redundant `revocationWriter.revokeMany` call from `cleanupExpiredSessions()` (30-day-old sessions cannot have valid `10m` access tokens).
  3. Guard `@Cron` jobs with a short Redis `SET key token NX EX` leader lock (or run crons only when `CRON_WORKERS_ENABLED=true`) and add a batched retention prune for `password_reset_tokens` (`WHERE expires_at < :cutoff OR used_at < :cutoff`).
  ```ts
  // src/modules/iam/sessions/services/session-maintenance.service.ts
  async reconcileAuthState(): Promise<void> {
    const now = new Date();
    const windowStart = new Date(now.getTime() - (JWT_ACCESS_TTL_SECONDS + 120) * 1000);
    let lastId: string | undefined;

    for (;;) {
      const qb = this.sessionRepo
        .createQueryBuilder('session')
        .select(['session.id'])
        .where(
          `(
            (session.revoked_at > :windowStart AND session.revoked_at <= :now)
            OR (session.expires_at > :windowStart AND session.expires_at <= :now)
            OR (session.absolute_expires_at > :windowStart AND session.absolute_expires_at <= :now)
          )`,
          { windowStart, now },
        )
        .orderBy('session.id', 'ASC')
        .take(500);
      if (lastId) qb.andWhere('session.id > :lastId', { lastId });
      const rows = await qb.getMany();
      if (rows.length === 0) return;
      await this.revocationWriter.revokeMany(rows.map((r) => r.id));
      if (rows.length < 500) return;
      lastId = rows[rows.length - 1]!.id;
    }
  }
  ```
- **Effort:** `M`

---

### [F-09] Unescaped `ILIKE` wildcards, missing `users("created_at", "id")` index & `timeoutMs`, and unconfigured `pg` connection pool limits
- **Severity / Category / OWASP ref:** **Medium** (Confirmed Bug & Scalability Risk, Confidence: High) / Performance & Input Handling — Database / **OWASP ASVS v4.0.3 V5.3.4**
- **Location:** `src/modules/iam/users/repositories/user.repository.ts:68-92`, `src/modules/iam/users/entities/user.entity.ts:12-18`, `src/infrastructure/database/data-source.ts:4-15`
- **Problem:**
  1. **Unescaped `ILIKE` metacharacters & missing `timeoutMs`:** `UserRepository.findPaginated` interpolates `query.search.trim()` directly into `%...%` without escaping `\`, `%`, or `_`, and calls `paginateOffset` without `timeoutMs` (unlike `AuthAuditLogRepository` which sets `AUDIT_QUERY_TIMEOUT_MS`):
     ```ts
     // src/modules/iam/users/repositories/user.repository.ts:77-92
     if (query.search !== undefined && query.search.trim().length > 0) {
       const pattern = `%${query.search.trim()}%`;
       qb.andWhere(
         '(user.email ILIKE :search OR user.display_name ILIKE :search)',
         { search: pattern },
       );
     }
     return paginateOffset(qb, {
       page: query.page,
       limit: query.limit,
       sort: { sortBy: query.sortBy, sortOrder: query.sortOrder },
       allowlist: ADMIN_USER_SORT_COLUMNS,
       defaultSort: { sortKey: 'createdAt', direction: 'DESC' },
     });
     ```
  2. **Missing pagination sort index:** `UserEntity` (`user.entity.ts:12-18`) only indexes `email`, `phone`, and partial `role`. Default admin user listing (`ORDER BY user.created_at DESC, user.id DESC`) performs a full-table sort on `users`, and leading-wildcard `ILIKE` performs a sequential scan without `pg_trgm` GIN indexes.
  3. **Unbounded `pg` connection wait:** `getDataSourceOptions` (`data-source.ts:4-15`) passes no `extra` pool options to `pg`, leaving `connectionTimeoutMillis` at `0` (infinite wait when Postgres is unreachable) and pool `max` hardcoded at `pg`'s default `10`.
- **Impact:** Searching `_` or `%` matches unintended rows and triggers heavy pathological pattern scans; listing users at `100k+` rows forces external disk sorts without a query timeout; during DB network partitions, requests hang indefinitely waiting for TCP connection establishment.
- **Recommended fix:**
  1. Escape `ILIKE` metacharacters (`value.replace(/[\\%_]/g, '\\$&')` with `ESCAPE '\\'`) and pass `timeoutMs: 5000` to `paginateOffset`.
  2. Add `@Index('users_created_at_id_idx', ['createdAt', 'id'])` on `UserEntity` via a TypeORM migration (and optionally a `pg_trgm` GIN index if substring search is required at scale).
  3. Expose `DB_POOL_MAX` (default `20`), `DB_IDLE_TIMEOUT_MS` (`30000`), and `DB_CONNECT_TIMEOUT_MS` (`5000`) in `env.schema.ts` and wire `extra` in `getDataSourceOptions()`:
  ```ts
  // Escape helper for UserRepository.findPaginated
  const escaped = query.search.trim().replace(/[\\%_]/g, '\\$&');
  qb.andWhere(
    `(user.email ILIKE :search ESCAPE '\\' OR user.display_name ILIKE :search ESCAPE '\\')`,
    { search: `%${escaped}%` },
  );

  // src/infrastructure/database/data-source.ts
  extra: {
    max: Number(process.env.DB_POOL_MAX ?? 20),
    idleTimeoutMillis: Number(process.env.DB_IDLE_TIMEOUT_MS ?? 30_000),
    connectionTimeoutMillis: Number(process.env.DB_CONNECT_TIMEOUT_MS ?? 5_000),
  },
  ```
- **Effort:** `S`

---

### [F-10] `CustomThrottlerGuard` drops `Retry-After` metadata on `429` responses; `Argon2Service` throws raw NestJS `HttpException`
- **Severity / Category / OWASP ref:** **Medium** (Confirmed Bug, Confidence: High) / Code Quality & Security — Error Contract Consistency / **OWASP ASVS v4.0.3 V1.11.2, V7.4.1**
- **Location:** `src/common/guards/custom-throttler.guard.ts:38-43` and `src/infrastructure/crypto/services/argon2.service.ts:47, 102-106`
- **Problem:**
  1. `CustomThrottlerGuard.throwThrottlingException()` ignores `_throttlerLimitDetail` (`timeToBlockExpire` / `timeToExpire`) and calls `AppException.tooManyRequests()` with `retryAfterMs = undefined`:
     ```ts
     // src/common/guards/custom-throttler.guard.ts:38-43
     protected async throwThrottlingException(
       _context: ExecutionContext,
       _throttlerLimitDetail: ThrottlerLimitDetail,
     ): Promise<void> {
       throw AppException.tooManyRequests();
     }
     ```
     Consequently, `AllExceptionFilter` (`all-exception.filter.ts:75-80`) never sets the `Retry-After` HTTP header on any guard-enforced `429` response (contradicting RFC 9110 and OpenAPI docs).
  2. `Argon2Service` (`argon2.service.ts:47, 102-106`) and `SmtpMailProvider` (`smtp-mail.provider.ts:43, 63`) throw raw NestJS `InternalServerErrorException` / `ServiceUnavailableException` with hardcoded English strings instead of localized `AppException`, bypassing structured `ErrorCode` mapping and `Retry-After` on Argon2 queue saturation.
- **Impact:** Well-behaved frontend/mobile clients receive no `Retry-After` backoff hint during rate limiting or Argon2 load shedding and hammer the API aggressively; non-English (`ar`) clients receive unlocalized English fallback messages when Argon2 sheds load.
- **Recommended fix:** Forward `(timeToBlockExpire || timeToExpire) * 1000` into `AppException.tooManyRequests()`, and throw `AppException.serviceUnavailable(ErrorCode.SERVICE_UNAVAILABLE, 'error.serviceUnavailable')` / `AppException.internal()` in `Argon2Service`:
  ```ts
  // src/common/guards/custom-throttler.guard.ts:38-48
  protected async throwThrottlingException(
    _context: ExecutionContext,
    throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<void> {
    const retrySeconds =
      throttlerLimitDetail.timeToBlockExpire > 0
        ? throttlerLimitDetail.timeToBlockExpire
        : throttlerLimitDetail.timeToExpire;
    const retryAfterMs = retrySeconds > 0 ? retrySeconds * 1000 : undefined;
    throw AppException.tooManyRequests(
      ErrorCode.RATE_LIMITED,
      'error.rateLimited',
      retryAfterMs,
    );
  }
  ```
- **Effort:** `S`

---

### [F-11] `CookieCsrfGuard` hardcodes route suffix strings instead of endpoint metadata and re-parses `CORS_ORIGINS` per request
- **Severity / Category / OWASP ref:** **Medium** (Architectural & Security Risk, Confidence: High) / Clean Architecture & Transport Security — CSRF / **OWASP ASVS v4.0.3 V4.2.2, V3.4.3**; **OWASP Top 10 A01:2021 Broken Access Control**
- **Location:** `src/modules/iam/auth/guards/cookie-csrf.guard.ts:33-35, 50-73` and `src/modules/iam/auth/auth.controller.ts:620`
- **Problem:** `CookieCsrfGuard` determines whether an incoming request without existing auth cookies sets an auth cookie by matching hardcoded URL path suffixes in `setsAuthCookie()`:
  ```ts
  // src/modules/iam/auth/guards/cookie-csrf.guard.ts:50-62
  private setsAuthCookie(method: string, requestUrl: string): boolean {
    if (method.toUpperCase() !== 'POST') return false;
    const pathname = new URL(requestUrl, 'http://localhost').pathname;
    if (OAUTH_LINK_START_PATTERN.test(pathname)) return true;
    return [
      '/auth/login',
      '/auth/login/verify',
      '/auth/login/recovery',
      '/auth/signup/verify',
      '/auth/refresh',
      '/auth/oauth/exchange',
    ].some((route) => pathname.endsWith(route));
  }
  ```
  Notice `/auth/signup/complete` is already missing from this list (despite `@ApiOriginCsrfHeader(true)` at `auth.controller.ts:620`—so calling `/auth/signup/complete` without a cookie returns `401 AUTH_TOKEN_INVALID` instead of `403 AUTH_ORIGIN_REQUIRED`). Worse, in a starter repo, any new cookie-setting `POST`/`PUT`/`PATCH` endpoint added by downstream developers silently skips Login-CSRF `Origin` validation unless they remember to edit `CookieCsrfGuard`! Additionally, `allowedOrigins()` (`lines 64-73`) splits `CORS_ORIGINS` and constructs `new URL()` instances on every mutating cookie request instead of caching a `ReadonlySet<string>` in the constructor.
- **Recommended fix:** Introduce a `@RequireOriginCsrf()` route decorator (co-located with or unified into `@ApiOriginCsrfHeader(true)` via `applyDecorators`), inspect `Reflector` metadata in `CookieCsrfGuard`, move `CookieCsrfGuard` to `src/common/guards/` (or keep metadata key in `src/common/decorators/`), and precompute `allowedOrigins: ReadonlySet<string>` once in `constructor`:
  ```ts
  // src/common/decorators/require-origin-csrf.decorator.ts
  export const REQUIRE_ORIGIN_CSRF_KEY = 'security:requireOriginCsrf';
  export const RequireOriginCsrf = () => SetMetadata(REQUIRE_ORIGIN_CSRF_KEY, true);

  // src/modules/iam/auth/guards/cookie-csrf.guard.ts
  @Injectable()
  export class CookieCsrfGuard implements CanActivate {
    private readonly allowedOriginsSet: ReadonlySet<string>;
    private readonly refreshCookieName: string;

    constructor(
      private readonly config: ConfigService,
      private readonly reflector: Reflector,
    ) {
      this.refreshCookieName = this.config.getOrThrow<string>('COOKIE_NAME');
      this.allowedOriginsSet = this.buildAllowedOrigins();
    }

    canActivate(context: ExecutionContext): boolean {
      const request = context.switchToHttp().getRequest<FastifyRequest>();
      if (SAFE_METHODS.has(request.method.toUpperCase())) return true;

      const requiresOrigin = this.reflector.getAllAndOverride<boolean>(
        REQUIRE_ORIGIN_CSRF_KEY,
        [context.getHandler(), context.getClass()],
      );
      if (!this.hasAuthCookie(request) && !requiresOrigin) return true;
      // validate request.headers.origin against this.allowedOriginsSet ...
    }
  }
  ```
- **Effort:** `S`

---

### [F-12] Missing `Dockerfile` and CI workflow, permissive `.oxlintrc.json` (`no-explicit-any: off`), and `tsc` excluding test suites
- **Severity / Category / OWASP ref:** **Medium** (Operational & Quality Risk, Confidence: High) / Production Readiness & Code Quality — Build, Lint & Supply Chain / **OWASP ASVS v4.0.3 V14.2.1**
- **Location:** `.oxlintrc.json:3-6`, `tsconfig.json:30-31`, `package.json:9-33`, `.dockerignore:1-13`
- **Problem:**
  1. **No production `Dockerfile` or `.github/workflows` CI:** `.dockerignore` exists (`13` lines), and `docker-compose.yml` runs local Postgres/Redis/Mailpit, but there is **no** multi-stage non-root `Dockerfile` and **no** CI pipeline enforcing lint, typecheck, unit/integration/migration tests, `openapi:export` drift, or `npm audit`.
  2. **Disabled `no-explicit-any` and minimal lint rules:** `.oxlintrc.json` turns off `typescript/no-explicit-any` and configures only a single active rule:
     ```json
     // .oxlintrc.json:3-6
     "rules": {
       "typescript/no-explicit-any": "off",
       "typescript/no-floating-promises": "error"
     }
     ```
  3. **Test files never typechecked by `tsc`:** `tsconfig.json:31` excludes `"src/**/*.spec.ts"` and `"test"`, and `vitest.config.ts` transpiles tests via `unplugin-swc` (which strips types without checking them). No `typecheck` script runs `tsc -p tsconfig.spec.json --noEmit`, allowing broken TypeScript types in tests to pass `npm run build` and `npm test` unnoticed.
- **Impact:** Downstream repositories cloned from this template start without reproducible container builds, without automated CI gates, with `any` regressions permitted by the linter, and with un-typechecked test suites.
- **Recommended fix:**
  1. Add `"typecheck": "tsc -p tsconfig.build.json --noEmit && tsc -p tsconfig.spec.json --noEmit"` to `package.json`.
  2. Enable `"typescript/no-explicit-any": "warn"` (scoped `"off"` only for `*.spec.ts` overrides if needed), `"typescript/no-misused-promises": "error"`, and `"oxc/no-async-await": "off"` / correctness categories in `.oxlintrc.json`.
  3. Add a hardened multi-stage `Dockerfile` (`node:22-alpine`, `npm ci --omit=dev`, `USER node`, `ENV UV_THREADPOOL_SIZE=8 NODE_ENV=production`) and `.github/workflows/ci.yml` running `lint`, `typecheck`, `test`, `test:migrations`, `test:int`, `test:e2e`, and `npm audit --omit=dev`.
- **Effort:** `M`

---

### [F-13] Uncleaned `setTimeout` handle in `HealthService.withTimeout` and missing production `REDIS_URL` guard in BullMQ config
- **Severity / Category / OWASP ref:** **Low** (Confirmed Bug, Confidence: High) / Performance & Production Readiness — Resource Hygiene
- **Location:** `src/modules/health/health.service.ts:18-24` and `src/infrastructure/queue/queue.config.ts:12-22`
- **Problem:**
  1. `HealthService.withTimeout()` creates a `2000ms` timer via `Promise.race` without calling `clearTimeout` or `.unref()` when the DB/Redis check resolves in `<5ms`:
     ```ts
     // src/modules/health/health.service.ts:18-24
     const withTimeout = <T>(p: Promise<T>, ms = CHECK_TIMEOUT_MS): Promise<T> =>
       Promise.race([
         p,
         new Promise<never>((_, rej) =>
           setTimeout(() => rej(new Error('Health check timeout')), ms),
         ),
       ]);
     ```
     Every Kubernetes `/health/ready` probe leaks two active `Timeout` closures on the event loop for `2s` and prevents clean immediate test teardown without `.unref()`.
  2. `redisClientProvider` (`redis.provider.ts:14-19`) enforces `config.getOrThrow('REDIS_URL')` in production, whereas `createBullRootConfig` (`queue.config.ts:17`) silently defaults to `'redis://localhost:6379'`.
- **Recommended fix:** Clear the timer in `finally` inside `withTimeout`, and share `resolveRedisUrl(config)` between `RedisModule` and `QueueModule`:
  ```ts
  // src/modules/health/health.service.ts
  async function withTimeout<T>(promise: Promise<T>, ms = CHECK_TIMEOUT_MS): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Health check timeout')), ms);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  ```
- **Effort:** `S`

---

### [F-14] Hardcoded starter cookie/URL constants, Google-coupled OAuth wiring, mixed Arabic/English comments, and no claims-contributor seam
- **Severity / Category / OWASP ref:** **Low** (Architecture & Reusability Suggestion, Confidence: High) / Clean Architecture — Template Reusability & Multi-Tenancy Extension Points
- **Location:** `src/config/env.schema.ts:781-788`, `src/modules/iam/auth/services/password-management.service.ts:116`, `src/infrastructure/cookies/cookie.constants.ts:1-9`, `src/modules/iam/auth/services/auth-session-issuer.service.ts:52-77`, `src/infrastructure/crypto/services/argon2.service.ts:40-79`
- **Problem:**
  1. **Hardcoded paths & cookie names:** `password-management.service.ts:116` hardcodes `new URL('/reset-password', appUrl)` (while `PasswordResetTokenEntity` already has a `redirect_path` column that is always written as `null` at line `104`!); `cookie.constants.ts` hardcodes `__Host-signup_token` and `oauth_tx` / `oauth_handoff` prefixes; `env.schema.ts:782-788` hardcodes `__Secure-iam_rt`, `/auth/oauth/callback`, and `/settings/security`.
  2. **OAuth provider seam:** `OAuthProvider` enum only contains `GOOGLE`, and `OAuthAuthService` injects `GoogleOidcClientService` directly rather than resolving providers through an `IOidcProviderRegistry` keyed by `OAuthProvider` (so adding GitHub/Microsoft/Apple requires editing `OAuthAuthService` instead of registering a provider).
  3. **Future Tenant Authorization seam:** `AccessTokenClaims` (`jwt.interfaces.ts`) and `AuthenticatedUser` (`authenticated-user.interface.ts`) carry `{ sub, sid, role, jti }`. There is no optional DI token (`ACCESS_TOKEN_CLAIMS_ENRICHER` or `SESSION_CONTEXT_RESOLVER`) allowing downstream multi-tenant SaaS clones to attach `activeOrgId` / `tenantId` or resolve tenant membership in a separate guard **after** `AccessTokenGuard` without rewriting `AuthSessionIssuerService` and `RefreshService`.
  4. **Mixed-language source comments:** Infrastructure files (`argon2.service.ts:40-79`, `hashing.service.ts`, `health.service.ts`) mix Arabic comments with English JSDoc across the template.
- **Recommended fix:**
  1. Add `PASSWORD_RESET_PATH` (default `'/reset-password'`) and `COOKIE_PREFIX` (default `'iam'`) to `env.schema.ts`.
  2. Extract an `IOidcClient` interface + `@Inject(OIDC_CLIENTS)` map in `OAuthModule`.
  3. Define an optional `@Optional() @Inject(AUTH_CLAIMS_CONTRIBUTOR)` interface in `AuthSessionIssuerService` / `AccessTokenGuard` (default no-op) and reserve `request.tenantContext` so downstream projects plug in tenant RBAC purely additively.
  4. Standardize source-code comments to English while keeping Arabic documentation in `docs/arabic.md` and `src/i18n/ar/`.
- **Effort:** `M`

---

### [F-15] `app.e2e-spec.ts` duplicates `main.ts` bootstrap partially (omitting CORS, `bodyLimit`, trustProxy) and `AdminUsersController` lacks HTTP integration tests
- **Severity / Category / OWASP ref:** **Low** (Quality & Verification Risk, Confidence: High) / Production Readiness — E2E Parity & Security Flow Coverage
- **Location:** `test/app.e2e-spec.ts:25-59`, `src/main.ts:39-145`
- **Problem:** `test/app.e2e-spec.ts` manually reconstructs Fastify plugins and hooks (`lines 30-58`) instead of calling a shared bootstrap factory from `src/bootstrap.ts`. Consequently, E2E tests run with `trustProxy: true` instead of `resolveFastifyTrustProxy(env)`, omit `bodyLimit: 64 * 1024`, omit `enableCors(...)`, and omit `enableShutdownHooks()`, and only exercise 3 smoke assertions (`/health`, `/health/ready`, `/docs`). Furthermore, the newly added `AdminUsersController` (`GET/POST/PATCH/DELETE /api/v1/admin/users`) has unit specs (`admin-users.service.spec.ts`) but **zero** HTTP integration specs verifying `RolesGuard`, `CustomValidationPipe`, `ParseUUIDPipe`, SQL pagination/search, and session revocation end-to-end against PostgreSQL + Redis.
- **Recommended fix:** Extract `configureApp(app: NestFastifyApplication): Promise<void>` from `src/main.ts` into `src/app.bootstrap.ts` so `main.ts`, `test/app.e2e-spec.ts`, and `test/*-http.int-spec.ts` run the **exact** production middleware, CORS, `bodyLimit`, trust-proxy, Helmet, and hook pipeline; add `test/admin-users.int-spec.ts`.
- **Effort:** `M`

---

## 4. Refactoring Roadmap

### Phase 0 — Blockers (must fix before any project uses this starter)

| Task ID | Description | Files Touched | Effort | Dependencies | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `T-01` | Fix `F-01`: Remove `deviceId`/`User-Agent` fingerprinting from `CustomThrottlerGuard.getGuestTracker()` so guest buckets key strictly on `normalizeIp(req.ip)`. | `src/common/guards/custom-throttler.guard.ts`, `src/common/guards/custom-throttler.guard.spec.ts` | `S` | None | Sending `16` unauthenticated requests within `10s` from one IP with `16` distinct `X-Device-Id` and `User-Agent` values returns `429 RATE_LIMITED` on the 16th request. |
| `T-02` | Fix `F-02`: Enforce `SUPER_ADMIN`-only management of `ADMIN` accounts, forbid self-update/self-delete, lock target user row in transaction, add `ROLE_CHANGED` session revoke reason migration, and revoke PostgreSQL + Redis sessions whenever `role` changes or `status` becomes `SUSPENDED`. | `src/modules/iam/users/controllers/admin-users.controller.ts`, `src/modules/iam/users/services/admin-users.service.ts`, `src/modules/iam/sessions/enums/session-revoke-reason.enum.ts`, `src/infrastructure/database/migrations/<ts>-AddRoleChangedRevokeReason.ts` | `M` | None | `ADMIN` receives `403` when creating/updating/deleting any `ADMIN`; `SUPER_ADMIN` demoting an `ADMIN` to `USER` immediately deletes `auth:at:{sid}` / writes `auth:revoked:{sid}` in Redis so the demoted user's existing Bearer token gets `401` on the next request. |
| `T-03` | Fix `F-03`: Enforce atomic Redis `60s` cooldown and `5/hour` cap on `AccountExists` emails (`signupStart`/`signupResend`) and `PasswordReset` emails (`requestPasswordReset`) while preserving identical `202` response payloads and `200ms` timing floor. | `src/modules/iam/otp/otp.service.ts`, `src/modules/iam/auth/services/signup.service.ts`, `src/modules/iam/auth/services/password-management.service.ts` | `S` | None | Calling `POST /auth/signup/start` or `POST /auth/password-reset/request` 10 times across 10 different IPs for an existing user enqueues `1` email within `60s` and at most `5` within `3600s`, returning `202` on every call. |
| `T-04` | Fix `F-05`: Reject `.env.example` placeholder strings and zero-entropy keys in `env.schema.ts` when `NODE_ENV=production`; blank out secret values in `.env.example` and fix `GOOGLE_CALLBACK_URL` port to `3000`. | `src/config/env.schema.ts`, `src/config/env.schema.spec.ts`, `.env.example` | `S` | None | `validateEnv()` with `NODE_ENV=production` and any default `.env.example` secret (`0000...`, `replace-with-...`) throws a `Configuration validation failed` error. |

### Phase 1 — Security Hardening

| Task ID | Description | Files Touched | Effort | Dependencies | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `T-05` | Fix `F-04`: Add Redis-backed per-user step-up failure tracking (`5` failures -> `900s` lockout with `Retry-After` + `WARN` audit event) in `CredentialVerificationService` across password change, 2FA management, email change, and OAuth unlink. | `src/modules/iam/credentials/services/credential-verification.service.ts`, `src/modules/iam/auth/services/password-management.service.ts`, `src/modules/iam/users/services/user-security.service.ts`, `src/modules/iam/auth-audit/enums/auth-audit-event-type.enum.ts` | `M` | None | 5 consecutive wrong `currentPassword` calls across `/auth/change-password` and `/users/me/2fa/disable` trigger `429 RATE_LIMITED` with `Retry-After` on the 5th/6th call and record an audit log entry. |
| `T-06` | Fix `F-06`: Make Redis state/lockout lookup resilient to `HMAC_PEPPER_CURRENT` rotation by using `hashForAllVersions()` for lookup tokens (`__Host-signup_token`, OAuth `state`/handoff) and checking active lockouts across all configured pepper versions. | `src/modules/iam/otp/otp.service.ts`, `src/modules/iam/auth/services/signup.service.ts`, `src/modules/iam/oauth/services/oauth-state.service.ts`, `src/modules/iam/totp/services/totp.service.ts`, `src/modules/iam/auth/services/login-attempt.service.ts` | `M` | None | Issuing an OTP / `__Host-signup_token` / login lockout under `HMAC_PEPPER_CURRENT=1`, rotating to `HMAC_PEPPER_CURRENT=2` while keeping `"1"` in `HMAC_PEPPERS`, still verifies the token and still enforces the active lockout. |
| `T-07` | Fix `F-07`: Remove raw `${to.email}` logging from `SmtpMailProvider`, harden `LogFileWriter.write()` against throwing on stream errors, and add `WeakSet` cycle protection + `Date`/`Buffer` handling to `redactValue()`. | `src/infrastructure/mail/providers/smtp-mail.provider.ts`, `src/common/logger/log-file-writer.service.ts`, `src/common/utils/redact.util.ts` | `S` | None | Zero raw email addresses appear in `SmtpMailProvider` logs; circular objects passed to `AppLogger.error()` serialize `[Circular]` without throwing; simulated stream `error` does not crash `logger.log()`. |
| `T-08` | Fix `F-10`: Populate `retryAfterMs` in `CustomThrottlerGuard.throwThrottlingException()` and replace raw NestJS `HttpException` throws in `Argon2Service` / `SmtpMailProvider` with `AppException`. | `src/common/guards/custom-throttler.guard.ts`, `src/infrastructure/crypto/services/argon2.service.ts`, `src/infrastructure/mail/providers/smtp-mail.provider.ts` | `S` | `T-01` | Every `429` returned by `CustomThrottlerGuard` includes a positive integer `Retry-After` HTTP header; Argon2 queue timeout returns standardized `503` `SERVICE_UNAVAILABLE` envelope. |

### Phase 2 — Architecture & Code Quality

| Task ID | Description | Files Touched | Effort | Dependencies | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `T-09` | Fix `F-11`: Replace hardcoded URL suffix list in `CookieCsrfGuard.setsAuthCookie()` with `@RequireOriginCsrf()` decorator metadata (including `/auth/signup/complete`) and cache `allowedOrigins` `ReadonlySet` at construction time. | `src/common/decorators/swagger/api-headers.decorator.ts`, `src/modules/iam/auth/guards/cookie-csrf.guard.ts`, `src/modules/iam/auth/auth.controller.ts`, `src/modules/iam/users/controllers/users.controller.ts` | `S` | None | Calling any `@ApiOriginCsrfHeader(true)` / `@RequireOriginCsrf()` route (including `/auth/signup/complete`) without `Origin` returns `403 AUTH_ORIGIN_REQUIRED` even with zero cookies; `CORS_ORIGINS` is parsed once at startup. |
| `T-10` | Fix `F-14`: Parameterize `PASSWORD_RESET_PATH` and `COOKIE_PREFIX`, extract `IOidcClient` provider registry for OAuth, define optional `AUTH_CLAIMS_CONTRIBUTOR` seam for downstream tenant authorization, and normalize Arabic comments in `src/` to English. | `src/config/env.schema.ts`, `src/infrastructure/cookies/cookie.constants.ts`, `src/modules/iam/oauth/**`, `src/modules/iam/auth/services/auth-session-issuer.service.ts`, `src/infrastructure/crypto/services/*.ts` | `M` | None | Adding a mock second OAuth provider in unit tests requires zero edits to `OAuthAuthService`; zero non-English comments remain in `src/` outside `src/i18n/ar/`. |
| `T-11` | Fix `F-12` (Lint & Typecheck): Add `npm run typecheck` covering both `tsconfig.build.json` and `tsconfig.spec.json`; tighten `.oxlintrc.json` (`no-explicit-any: warn`, promise & correctness rules). | `package.json`, `.oxlintrc.json`, any test files with latent type errors | `S` | None | `npm run lint` and `npm run typecheck` exit `0` across all `src/**/*.ts` and `test/**/*.ts` files. |

### Phase 3 — Performance & Operations

| Task ID | Description | Files Touched | Effort | Dependencies | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `T-12` | Fix `F-08`: Restrict `SessionMaintenanceService.reconcileAuthState()` to a rolling `JWT_ACCESS_TTL_SECONDS + 120s` window (adding partial/supporting index if needed), drop redundant Redis fence writes on 30-day-old deleted sessions, guard scheduled crons with a Redis `SET NX EX` leader lock, and add a batched cleanup cron for expired/used `password_reset_tokens`. | `src/modules/iam/sessions/services/session-maintenance.service.ts`, `src/modules/iam/credentials/repositories/password-reset-token.repository.ts`, `src/modules/iam/credentials/services/password-reset-cleanup.service.ts` | `M` | None | With `10,000` sessions revoked `>1h` ago and `5` sessions revoked `<5m` ago, `reconcileAuthState()` selects and writes Redis fences for only the `5` recent sessions; only 1 pod executes the cron per interval; expired `password_reset_tokens` older than retention are pruned in batches. |
| `T-13` | Fix `F-09`: Escape `ILIKE` `%`/`_`/`\` wildcards and set `timeoutMs` in `UserRepository.findPaginated()`, add `users_created_at_id_idx` migration, and wire configurable PostgreSQL pool options (`DB_POOL_MAX`, `DB_IDLE_TIMEOUT_MS`, `DB_CONNECT_TIMEOUT_MS`) in `data-source.ts` + `env.schema.ts`. | `src/modules/iam/users/repositories/user.repository.ts`, `src/modules/iam/users/entities/user.entity.ts`, `src/infrastructure/database/data-source.ts`, `src/config/env.schema.ts`, `src/infrastructure/database/migrations/<ts>-AddUsersCreatedAtIdIndex.ts` | `S` | None | `?search=%` matches only literal `%` characters; `EXPLAIN` on `GET /api/v1/admin/users` uses `users_created_at_id_idx`; `schemaDiff.upQueries` is empty in `test:migrations`. |
| `T-14` | Fix `F-12` & `F-13` (Ops, Container & Timers): Fix timer cleanup in `HealthService.withTimeout()`, enforce production `REDIS_URL` in `queue.config.ts`, create production multi-stage non-root `Dockerfile`, and add `.github/workflows/ci.yml`. | `src/modules/health/health.service.ts`, `src/infrastructure/queue/queue.config.ts`, `Dockerfile`, `.github/workflows/ci.yml` | `M` | `T-11` | `docker build` produces a minimal non-root image running as `node`; `/health/ready` leaves zero pending timers after resolution; GitHub Actions workflow runs lint, typecheck, unit, migration, integration, and E2E suites. |

### Phase 4 — Nice-to-Have

| Task ID | Description | Files Touched | Effort | Dependencies | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `T-15` | Fix `F-15`: Extract shared `configureApp()` bootstrap helper used by `main.ts` and all HTTP/E2E suites; add `test/admin-users.int-spec.ts` and expand `test/app.e2e-spec.ts`. | `src/app.bootstrap.ts`, `src/main.ts`, `test/app.e2e-spec.ts`, `test/admin-users.int-spec.ts` | `M` | `T-02`, `T-09` | E2E tests verify `64 KiB` body limit (`413`), CORS preflight headers, `CookieCsrfGuard`, and full `AdminUsersController` RBAC + pagination flows. |
| `T-16` | Optional Bot-Defense Extension: Add pluggable `@RequireCaptcha()` guard + `ICaptchaVerifier` (`NoopCaptchaVerifier` by default, `TurnstileCaptchaVerifier` when `TURNSTILE_SECRET_KEY` is set) for `/auth/signup/start`, `/auth/login`, and `/auth/password-reset/request`. | `src/infrastructure/captcha/**`, `src/common/decorators/require-captcha.decorator.ts`, `src/config/env.schema.ts` | `M` | None | Disabled cleanly when `TURNSTILE_SECRET_KEY` is unset; rejects missing/invalid `cf-turnstile-response` tokens with `403` when enabled. |

---

## 5. Missing Tests (Prioritized)

### 1. Rate Limiting & Anti-Abuse (`High` Priority)
- **Header-spoofing bypass regression (`custom-throttler.guard.spec.ts` + `auth-http.int-spec.ts`):** Send `THROTTLE_SHORT_LIMIT + 1` unauthenticated requests from the same IP while randomizing `X-Device-Id`, `Cookie: deviceId=...`, and `User-Agent` on every request; assert `429` with `Retry-After` header on request `16`.
- **Existing-user email bombing regression (`signup.service.spec.ts` & `password-management.service.spec.ts`):** Call `signupStart(existingEmail)` and `signupResend(existingEmail)` 10 times within `60s`; assert `mailProducer.enqueueAccountExistsEmail` is called **once** (not 10 times) while every call returns `202 { status: 'sent', cooldownMs: 0 }`. Repeat for `requestPasswordReset(existingEmail)`.
- **IPv6 `/64` subnet normalization under throttling (`custom-throttler.guard.spec.ts`):** Verify two distinct IPv6 interface identifiers within `2001:db8:abcd:0012::/64` share a single guest/IP rate-limit bucket.

### 2. Admin Users RBAC & Session Revocation (`High` Priority)
- **Horizontal/vertical privilege escalation (`test/admin-users.int-spec.ts`):**
  - `ADMIN` calls `POST /api/v1/admin/users` with `{ role: 'admin' }` -> assert `403 FORBIDDEN`.
  - `ADMIN` calls `PATCH /api/v1/admin/users/:otherAdminId` (`{ status: 'suspended' }` or `{ role: 'user' }`) -> assert `403 FORBIDDEN`.
  - `ADMIN` calls `DELETE /api/v1/admin/users/:otherAdminId` -> assert `403 FORBIDDEN`.
  - `SUPER_ADMIN` calls `PATCH /api/v1/admin/users/:selfId` -> assert `403 FORBIDDEN`.
- **Immediate token invalidation on role demotion (`test/admin-users.int-spec.ts`):** Issue a live session + Bearer token to an `ADMIN`, have `SUPER_ADMIN` `PATCH` that user's role to `USER`, then immediately call `GET /api/v1/admin/users` with the `ADMIN`'s still-unexpired Bearer token and `POST /api/v1/auth/refresh` with their refresh cookie -> assert `401 UNAUTHORIZED` on both.
- **SQL `ILIKE` wildcard escaping (`test/admin-users.int-spec.ts`):** Seed `alice@example.com` and `a_b%c@example.com`; query `GET /api/v1/admin/users?search=%` and `?search=_` -> assert only literal matches are returned.

### 3. Step-Up Re-Authentication & Key Rotation (`Medium` Priority)
- **Step-up password brute-force lockout (`credential-verification.service.spec.ts`):** Submit `5` wrong `currentPassword` attempts on `changePassword` / `disableTotp`; assert `429 RATE_LIMITED` with `Retry-After` on attempt `5`/`6` even when valid `currentPassword` is supplied on attempt `6`.
- **Live `HMAC_PEPPER_CURRENT` rotation continuity (`otp.service.spec.ts`, `signup.service.spec.ts`, `oauth-state.service.spec.ts`):**
  - Trigger OTP lockout under `HMAC_PEPPER_CURRENT=1`, instantiate service with `HMAC_PEPPERS={"1": ..., "2": ...}` and `HMAC_PEPPER_CURRENT=2`, assert user remains locked out.
  - Issue `__Host-signup_token` and OAuth `state` under version `1`, verify consumption succeeds under version `2`.

### 4. Session Maintenance & E2E Bootstrap Parity (`Medium` Priority)
- **Windowed `reconcileAuthState()` test (`session-maintenance.service.spec.ts`):** Seed sessions revoked `20` days ago and `2` minutes ago; assert `revocationWriter.revokeMany` is called **only** with the `2`-minute-old session IDs.
- **Production pipeline E2E tests (`test/app.e2e-spec.ts`):**
  - `POST /api/v1/auth/login` with `>64 KiB` JSON payload -> assert `413 Payload Too Large` envelope.
  - `POST /api/v1/auth/signup/complete` without cookies and without `Origin` header -> assert `403 AUTH_ORIGIN_REQUIRED`.
  - `OPTIONS /api/v1/auth/login` from allowed vs disallowed `Origin` -> assert exact CORS headers.

---

## 6. Template-Repo Cleanup Checklist

When cloning `nest-auth-starter` to bootstrap a new product or SaaS backend, complete every item below:

- [ ] **Identity & Metadata:** Update `name`, `description`, and `version` in `package.json`, service/container/DB names (`nest_auth_starter`, `auth_user`) in `docker-compose.yml` and `.env.example`, and OpenAPI metadata in `src/main.ts:137-141` + `scripts/export-openapi.ts`, then re-run `npm run openapi:export`.
- [ ] **Generate Fresh Cryptographic Keys & Secrets (Never Copy `.env.example`):**
  - Generate a fresh 2048/4096-bit RSA keypair (`JWT_PRIVATE_KEY_PEM`, `JWT_PUBLIC_KEY_PEM`) and unique `JWT_KID`, `JWT_ISSUER`, and `JWT_AUDIENCE`.
  - Generate cryptographically random 32-byte values (`openssl rand -hex 32`) for `HMAC_PEPPERS`, `TOTP_ENCRYPTION_KEYS`, and `COOKIE_SECRET`.
- [ ] **Cookie & Frontend Route Branding:**
  - Override `COOKIE_NAME` (defaults to `__Secure-iam_rt` / `iam_rt` in `src/config/env.schema.ts:782`) and parameterize `COOKIE_PREFIX` (`__Host-signup_token`, `oauth_tx`, `oauth_handoff` in `src/infrastructure/cookies/cookie.constants.ts`) so multiple apps under shared local/staging origins do not collide.
  - Verify frontend URL paths: `OAUTH_FRONTEND_REDIRECT_URL` (`/auth/oauth/callback`), `OAUTH_FRONTEND_LINK_REDIRECT_URL` (`/settings/security`), and password reset path (`/reset-password` in `password-management.service.ts:116`).
- [ ] **Reverse Proxy & Network Security:**
  - Explicitly set `TRUST_PROXY_CIDRS` (e.g., Cloudflare / AWS ALB / Ingress subnet CIDRs) or `TRUST_PROXY_HOPS` in production (`fastify-trust-proxy.ts` defaults to `false` in production when unset, causing `req.ip` to see the load balancer IP and lumping all users into one rate-limit bucket!).
  - Keep `ALLOW_INSECURE_INTERNAL_NETWORK=false` unless Postgres and Redis communicate over an isolated mTLS/VPC-private mesh.
- [ ] **Database Migrations Baseline:**
  - Optionally squash the 8 evolutionary starter migrations (`1769999999999-InitialAuthSchema.ts` through `1770000000006-AddAuthAuditLogs.ts`, including legacy drop/reset migrations `1770000000001` and `1770000000004`) into a single clean `0001-InitialIamSchema.ts` before first production deployment.
- [ ] **Mail & OAuth Providers:**
  - Configure `MAIL_PROVIDER=smtp` with verified SPF/DKIM/DMARC sender domain (`MAIL_FROM_ADDRESS`), or register a transactional HTTP API provider (`IMailProvider` adapter for SES/Postmark/Resend/Brevo).
  - Configure `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_CALLBACK_URL` (pointing to the **API** origin, or explicitly proxied), or disable OAuth UI buttons if left unset.
- [ ] **Multi-Tenant Authorization Extension Point (For B2B SaaS Clones):**
  - Keep `users.role` (`user` / `admin` / `super_admin`) strictly for **platform-operator** endpoints (`/api/v1/admin/*`).
  - Implement tenant membership (`organizations`, `organization_members`, `tenant_roles`) in a separate `src/modules/tenancy/` module guarded by a route-level `@TenantRoles()` guard running **after** `AccessTokenGuard`, rather than overloading `SystemRoleEnum`.

---

## 7. What's Done Well

Do **not** regress these architectural and security strengths during refactoring:

1. **Asymmetric RS256 JWT Pinning & Key Rotation (`src/infrastructure/jwt/custom-jwt.service.ts:28-145`):** Explicitly pins `algorithms: ['RS256']` (defeating `alg: none` and RSA->HMAC confusion), validates `iss`, `aud`, `exp`, `sub` UUID, `sid` UUID, and `jti` UUID, enforces `kid` header lookup against `JWT_KID` + `JWT_PREVIOUS_PUBLIC_KEYS` (`max 5`), and rejects private/public key mismatches at boot (`env.schema.ts:710-720`).
2. **Immediate Access-Token Revocation Fence (`src/modules/iam/auth/guards/access-token.guard.ts:55-68`, `auth-state.service.ts:15-65`):** Combines stateless RS256 signature verification with a single `MGET` (`auth:revoked:{sid}`, `auth:at:{sid}`) in Redis and fails closed (`503`) if Redis is unreachable, ensuring revoked sessions and rotated `jti`s are rejected immediately without hitting PostgreSQL.
3. **Atomic Refresh Rotation with Reuse Detection & Network-Race Grace Window (`src/modules/iam/auth/services/refresh.service.ts:59-250`):** Uses `SELECT ... FOR UPDATE` (`lockById`), domain-separated HMAC-SHA256 (`PepperService`) + `timingSafeEqual` across current and previous refresh hashes, revokes the entire session on replay outside `REUSE_GRACE_SECONDS` (`20s`), returns safe `409 AUTH_REFRESH_RACE` inside the window for concurrent tab refreshes, and compensates DB rotation if Redis `setActiveAccessToken` fails.
4. **Hardened OAuth 2.0 / OIDC Implementation (`src/modules/iam/auth/services/oauth-auth.service.ts`, `google-oidc-client.service.ts`, `oauth-state.service.ts`):** Uses PKCE (`S256`), `state`, OIDC `nonce`, browser-binding `HttpOnly` cookies (`oauth_tx`, `oauth_handoff`), two-phase atomic Redis claim/consume Lua scripts, strict `email_verified === true` enforcement (`google-oidc-client.service.ts:145`), and blocks silent account takeover on pre-existing password accounts by requiring explicit authenticated linking (`account_link_required`, `oauth-auth.service.ts:747-755`).
5. **TOTP Secret Encryption & Replay Prevention (`src/modules/iam/totp/services/totp.service.ts:300-455`, `encryption.service.ts`):** Encrypts TOTP secrets at rest with versioned `AES-256-GCM` (`12`-byte CSPRNG IV + `16`-byte auth tag), lazily re-encrypts on key rotation, prevents same-step TOTP replay atomically in SQL (`WHERE last_used_step IS NULL OR last_used_step < :matchedStep`), and uses 80-bit Crockford Base32 single-use peppered recovery codes.
6. **Argon2id Pre-Hashing, Transparent Rehash & Concurrency Shedding (`hashing.service.ts`, `argon2.service.ts`):** Pre-hashes passwords with versioned HMAC-SHA256 pepper (`PepperService`), hashes with OWASP-compliant Argon2id (`19 MiB`, `t=2`, `p=1`), transparently rehashes credentials on login when Argon2 parameters or `HMAC_PEPPER_CURRENT` change (`login.service.ts:210-228`), mitigates user-not-found timing skew via dummy Argon2 verification, and bounds libuv saturation via a bounded semaphore queue.
7. **Transactional Safety & Outbox-Aligned Audit Logging (`transaction.service.ts`, `auth-audit.service.ts`):** Detects accidental nested transactions via `AsyncLocalStorage`, records success audit logs atomically inside the business transaction (`recordInTransaction`), defers failure events (`emitPostTx`) and Redis side effects (`afterCommit`) until transaction exit, masks IPv4 (`/24`) and IPv6 (`/64`) addresses in audit metadata, and protects PostgreSQL `auth_audit_logs` with a DB-level immutability trigger (`1770000000006-AddAuthAuditLogs.ts`).
8. **Clean Module Layering & Schema Discipline:** Zero circular module dependencies (`Common` <- `Infrastructure` <- `Modules`), `synchronize: false` everywhere, strict DB `CHECK` constraints (`octet_length`, expiry invariants, partial unique indexes), reversible migrations verified by round-trip schema-diff tests (`test/migrations.migration.int-spec.ts`), and `0` production `npm audit` vulnerabilities.

---

## 8. Unverified / Needs Input

Per Rule 6, the following items either diverge between the review prompt's context description and the actual repository or depend on external deployment infrastructure that cannot be verified from source code alone:

1. **Prompt Context vs. Repository Architecture Divergences (Confirmed Absent in Repo):**
   - **Cloudflare Turnstile & `@RateLimit()` Token-Bucket Decorator:** Neither Cloudflare Turnstile verification nor a custom `@RateLimit()` token-bucket decorator (`rl:v1:...` Redis keys) exists anywhere in `src/`. Anti-abuse currently relies on `@nestjs/throttler` (`throttler:{name}:hits` ZSET Lua scripts) and `ATTEMPT_COUNTER_SCRIPTS`. *Needs input:* Should Turnstile (`T-16`) be added to the base template or kept out of core?
   - **Brevo / Hostinger Mail Adapters:** `IMailProvider` (`src/infrastructure/mail/mail.module.ts:28-38`) currently implements `ConsoleMailProvider`, `MailpitProvider`, and generic `SmtpMailProvider` (which works with Brevo/Hostinger SMTP credentials via `SMTP_HOST`/`SMTP_PORT`, but has no Brevo HTTP API adapter or provider-specific presets).
   - **`otps` & `signup_attempts` Tables:** These do not exist as PostgreSQL entities; both flows are intentionally ephemeral in Redis (`otp:*` and `signup_token:*`), which is cleaner and faster for short-lived challenges—confirm no regulatory requirement mandates relational persistence of failed signup/OTP rows beyond `auth_audit_logs`.
   - **Naming & Path Case:** Repository package name is `nest-auth-starter` with lowercase `src/common`, `src/infrastructure`, `src/modules` (`@common/*`, `@infrastructure/*`, `@modules/*`) and `HashingService` rather than `identity-and-access` / PascalCase folders / `HashService`.
2. **Production Edge / Reverse-Proxy Topology:**
   - What ingress layer fronts the service in production (Cloudflare, AWS ALB, Nginx, Traefik)? Confirm whether `TRUST_PROXY_CIDRS` will be populated in deployment manifests—if left unset in `NODE_ENV=production`, Fastify disables `trustProxy` (`fastify-trust-proxy.ts:27`), causing `req.ip` to resolve to the ingress proxy IP and throttling all external users under a single IP bucket.
3. **Redis High-Availability & Eviction Policy:**
   - Because `AccessTokenGuard` fails closed (`503 SERVICE_UNAVAILABLE`) when Redis is unreachable and stores active `jti` / revocation tombstones in Redis, confirm the production Redis instance uses `noeviction` (not `allkeys-lru`, which could evict `auth:revoked:{sid}` tombstones under memory pressure!) and runs with Sentinel/Cluster HA.
4. **Multi-Replica Worker & Cron Topology:**
   - Will production run dedicated worker pods (`QUEUE_WORKERS_ENABLED=true` on workers, `false` on HTTP API pods) or co-located workers on every API replica? Confirm whether `@nestjs/schedule` crons (`SessionMaintenanceService`, audit log pruning) should be gated behind a `CRON_ENABLED` env flag on a single worker deployment or coordinated via Redis distributed locks (`T-12`).
