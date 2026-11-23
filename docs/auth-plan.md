# Authentication session lifecycle notes

## Revocation fence

Revocation commits in PostgreSQL before Redis state is changed. After the DB
update, the service writes `auth:revoked:{sid}` for the access-token lifetime
(600 seconds) plus 60 seconds, then deletes `auth:at:{sid}`. Refresh and signup
activate a JTI only through an atomic Redis script that refuses to write while
the fence exists. The access-token guard reads the active JTI and fence
together.

If all bounded attempts to write the fence fail, the service logs a security
error and still attempts to delete the active-JTI key. A concurrent or
subsequent JTI write could then remain usable until the access token naturally
expires (at most 10 minutes). Redis availability and monitoring are therefore
part of the revocation guarantee.

After the fence expires, activation is technically possible again. The session
must remain revoked/expired in PostgreSQL, so normal refresh cannot reactivate
it; the fence lifetime also exceeds the maximum access-token lifetime.

## Login, TOTP 2FA, and session limits

Login always verifies a password hash, including a process-cached dummy hash
for unknown identifiers. The caller receives the same 401 for a wrong
password, an unknown account, an inactive account, or an unverified account.
Login rejects passwords longer than 256 characters before verification.

Failed-login counters use a peppered digest of the normalized email in Redis.
`LOGIN_MAX_FAILED_ATTEMPTS` and `LOGIN_FAILURE_WINDOW_SECONDS` set the
threshold and window; lock duration doubles from `LOGIN_LOCK_BASE_SECONDS` up
to `LOGIN_LOCK_MAX_SECONDS`. A correct password does not bypass an active
lock. This can temporarily deny the owner access if an attacker targets their
address, so the maximum duration is capped.

When `twoFactorEnabled = true`:
- Login verifies that an active `user_totp_credentials` row exists (`fail-closed`
  401 without incrementing `LoginAttemptService` if absent), then issues a
  user-agent-bound Redis challenge (`{ requiresVerification: true, challengeId, expiresAt }`)
  with no session, JTI, or refresh cookie.
- `POST /auth/login/verify` accepts a 6-digit RFC 6238 TOTP code verified via
  `TotpService.verifyUserTotp` (`±TOTP_WINDOW` steps around a single `Date.now()`
  snapshot, `last_used_step` replay guard, AES-256-GCM AAD-bound decryption and
  lazy key-version re-encryption) inside the session-creation transaction. Same-step
  replay (`matchedStep === last_used_step`) returns `400 OTP_INVALID` without
  incrementing failure counters.
- `POST /auth/login/recovery` accepts a single-use Crockford Base32 recovery
  code verified via `TotpService.consumeRecoveryCode` inside the session-creation
  transaction, preserves existing active sessions, and enqueues a localized
  `recovery_used` notice (with low-code warning when `<= 2` codes remain).
- Per-user TOTP attempts (`TOTP_MAX_FAILED_ATTEMPTS` / `TOTP_LOCK_SECONDS`) and
  recovery-code attempts (`RECOVERY_CODE_MAX_FAILED_ATTEMPTS` / `RECOVERY_CODE_LOCK_SECONDS`)
  use separate Redis lockouts, so a TOTP lockout does not block recovery login.
- TOTP credentials and recovery codes are managed exclusively via `/users/me/2fa/*`.
  `PATCH /users/me/2fa/disable` deletes TOTP and recovery records, sets
  `twoFactorEnabled = false`, retains the current session, revokes other sessions
  with `SessionRevokeReason.TWO_FACTOR_DISABLED` + Redis fencing, and enqueues
  a `disabled` notice.
- Password reset (`POST /auth/password-reset/confirm`) revokes all sessions with
  `SessionRevokeReason.PASSWORD_RESET` while keeping `twoFactorEnabled` and TOTP
  credentials intact; for an active, verified passwordless (OAuth-only) user
  with no `user_credentials` row, confirmation inserts the initial credential
  inside the same user-locked transaction. Soft deletion (`DELETE /users/me` or
  `setStatus(DELETED)`) removes `user_totp_credentials`, `user_recovery_codes`,
  and `user_oauth_accounts`, resets `twoFactorEnabled = false`, revokes all
  sessions (`ACCOUNT_DELETED`), and clears pending TOTP setup state post-commit.

## Step-up authentication for account-takeover paths

When `twoFactorEnabled = true`, reauthentication by password alone is hardened
with mandatory second-factor step-up (`code` XOR `recoveryCode`, verified via
`TotpService.verifyUserTotp` or `TotpService.consumeRecoveryCode` inside a
user-locked transaction sharing the user's TOTP and recovery lockout counters) on:
- `POST /users/me/email-change/request` (`RequestEmailChangeDto`)
- `POST /auth/change-password` (`ChangePasswordDto`)
- `DELETE /users/me` (`DeleteAccountDto`)
- `POST /users/me/oauth/:provider/link/start` (`OAuthReauthenticateDto`)
- `DELETE /users/me/oauth/:provider` (`OAuthReauthenticateDto`)

When `twoFactorEnabled = false`, existing password-only contracts are preserved.
When `twoFactorEnabled = true` and neither or both of `code`/`recoveryCode` are
supplied, requests fail with `400 VALIDATION_FAILED`.

## Google OAuth 2.0 / OIDC lifecycle

- **Authorization & Callback (`GET /auth/oauth/:provider/authorize`, `GET /auth/oauth/:provider/callback`):**
  Uses `openid-client` v6 with lazy cached discovery, bounded HTTP timeouts
  without retries, mandatory `prompt=select_account`, PKCE (`S256`), `state`,
  `nonce`, and RS256 ID token JWKS verification (`enableNonRepudiationChecks`).
  Browser-bound `oauth_tx` (`__Secure-oauth_tx` when secure, `HttpOnly`,
  `SameSite=Lax`, `Path=/${API_PREFIX}/auth/oauth`) mitigates login CSRF.
  Callbacks set `Cache-Control: no-store` and `Referrer-Policy: no-referrer`,
  always clear `oauth_tx`, never expose tokens or raw errors in URLs, consume
  Redis state on `error=access_denied`, and redirect to server-configured
  origins (`OAUTH_FRONTEND_REDIRECT_URL` / `OAUTH_FRONTEND_LINK_REDIRECT_URL`)
  using fragment-only handoff (`#code=<handoffCode>`) or `#status=linked` /
  allowlisted `#error=<code>` values. The SPA must immediately strip `#code`
  with `history.replaceState`.
- **Single-use Handoff Exchange (`POST /auth/oauth/exchange`):**
  Protected by `CookieCsrfGuard` (strict allowlisted `Origin`), requires the
  matching `oauth_handoff` cookie (`Path=/${API_PREFIX}/auth/oauth/exchange`)
  and `User-Agent` hash, and clears `oauth_handoff` on completion. Inside a
  user-locked PostgreSQL transaction (`lockUserSessions`), it re-verifies
  `status === ACTIVE` and `emailVerifiedAt !== null`. If `twoFactorEnabled = true`,
  it checks `TotpService.hasActiveCredential` (fail-closed `401` if absent) and
  returns `LoginChallengeResult` with no session or refresh cookie; otherwise it
  issues a session, records login, enforces `MAX_ACTIVE_SESSIONS`, and consumes
  the handoff code atomically before JTI activation.
- **No Auto-Linking & Passwordless Users:**
  Public OAuth login never auto-links to an existing `users` row (active
  verified/unverified → `#error=account_link_required`; suspended →
  `#error=account_suspended`; deleted → `#error=account_unavailable`) and never
  mutates `users.email` after initial provisioning. Newly provisioned Google
  users have `emailVerifiedAt` set, `avatarUrl: null`, no `user_credentials`
  row (`GET /users/me` reports `hasPassword: false`), and can initialize a
  password through `POST /auth/password-reset/request` + `/confirm`.
- **Authenticated Linking & Unlinking (`GET /users/me/oauth`, `POST /users/me/oauth/:provider/link/start`, `DELETE /users/me/oauth/:provider`):**
  `GET /users/me/oauth` returns linked provider projections without
  `providerSubject`. Linking requires password (+ TOTP/recovery step-up when
  2FA is enabled), strict `Origin` validation, and sets `oauth_tx`; callback
  completion enqueues `SEND_OAUTH_NOTICE` (`variant: 'linked'`). Unlinking
  checks the last-auth-method guard (`hasPassword || linkedCount > 1` →
  `409 AUTH_OAUTH_LAST_AUTH_METHOD`) **before** Argon2 password verification,
  re-checks and runs step-up inside `lockUserSessions`, preserves the current
  session while revoking all other active sessions with
  `SessionRevokeReason.OAUTH_UNLINKED` (`1770000000005-AddOAuthUnlinkedSessionRevokeReason`)
  plus Redis fencing, and enqueues `SEND_OAUTH_NOTICE` (`variant: 'unlinked'`).
- **Same-Site Deployment Constraint:**
  Because `oauth_tx` and `oauth_handoff` use `SameSite=Lax`, the SPA and API
  must be deployed same-site and frontend `fetch` calls to `link/start` and
  `exchange` must include `credentials: 'include'`.
- **Disabled Provider Semantics:**
  When `GOOGLE_CLIENT_ID` is unset, `GET /auth/oauth/:provider/authorize` and
  `/callback` redirect `302` to `${OAUTH_FRONTEND_REDIRECT_URL}#error=provider_unavailable`,
  while API endpoints (`POST /auth/oauth/exchange`,
  `POST /users/me/oauth/:provider/link/start`) return `404 RESOURCE_NOT_FOUND`.

## Concurrent logins & signup floor

Concurrent logins serialize on the user row while a session is created and the
oldest overflow sessions are marked revoked in the same PostgreSQL transaction.
After commit, those sessions follow the normal Redis fence-and-delete path.
`MAX_ACTIVE_SESSIONS` controls the cap.

Signup start returns a fixed response for registered and unregistered
addresses. Both paths have a 200 ms minimum response duration to reduce timing
differences; slower database, Redis, or mail-queue operations can exceed that
floor. Email OTP (`OtpService`) is scoped strictly to signup (`CONFIRM_EMAIL`),
password reset (`RESET_PASSWORD`), and email change (`UPDATE_EMAIL`).

## Authentication throttles

Route-specific limits are listed in `.env.example`. `AuthThrottle` selects
only the named limiters for each route; unrelated auth limiters and the generic
short/default profiles do not stack on those routes. OTP/2FA verification has its
own lower IP and challenge/user identifier limits (`authOtpVerifyIp`,
`authChallengeIdentifier`, `authSensitiveIdentifier`), in addition to `OtpService`
and `TotpService` failed-code retry caps. Public OAuth routes use the
`AUTH_OAUTH_IP_*` (`authOAuthIp`) limiter, and logout and session-management
routes use the `AUTH_SESSIONS_IP_*` settings.

## Authentication audit logs & admin module

- **Storage & Immutability (`1770000000006-AddAuthAuditLogs`):**
  `auth_audit_logs` stores append-only authentication and account-security events
  with PostgreSQL `CHECK` constraints, `inet` IP validation, and `BEFORE UPDATE OR DELETE`
  / `BEFORE TRUNCATE` triggers. Unprotected `UPDATE`, `DELETE`, and `TRUNCATE`
  statements fail with SQLSTATE `23001`. Controlled deletion is permitted only inside
  a transaction setting `app.audit_retention_prune = 'on'` (daily retention pruning
  in `AuthAuditMaintenanceService`: `AUDIT_LOG_RETENTION_DAYS` for standard events,
  `AUDIT_LOG_CRITICAL_RETENTION_DAYS` for `critical` events) or
  `app.audit_admin_delete = 'on'` (`AuthAuditLogRepository.deleteById`).
- **Write-Side Leaf Module (`AuditModule`):**
  `AuditModule` is a pure leaf module imported by `AuthModule`, `UsersModule`, and
  `SessionsModule`. State-mutating auth flows write atomically via
  `AuthAuditService.recordInTransaction` (deferring structured `AppLogger` output to
  `TransactionService.afterCommit`), while failure/non-transactional paths use
  `recordBestEffort` or `emitPostTx` (via `TransactionService.afterExit`). `TotpModule`
  remains completely decoupled from `AuditModule`, emitting neutral domain events
  defined in `@common/events/security.events.js`. `RequestContextService` (`nestjs-cls`)
  captures the server-generated `requestId`, normalized `ipAddress`, and `userAgent`
  at the Fastify `onRequest` boundary.
- **Admin Endpoints (`AdminModule` / `AdminAuthAuditModule`):**
  `AdminModule` aggregates domain-specific admin submodules without a god-class root
  controller. Controllers under `src/modules/admin/modules/` use the composed
  `@AdminController(subPath)` decorator (`Controller('admin/' + subPath)`, opt-in
  `RolesGuard`, default `@Roles([SystemRoleEnum.ADMIN, SystemRoleEnum.SUPER_ADMIN])`,
  `@ApiBearerAuth()`, and `@ApiTags(...)`). All `/api/v1/admin/*` responses carry
  `Cache-Control: no-store`.
  - `GET /api/v1/admin/auth-audit` (`ADMIN`, `SUPER_ADMIN`, `authUserIp`/`authUserIdentifier`):
    lists audit records ordered newest-first (`statement_timeout`-guarded), stripping
    `identifierHash` and `pepperVersion`.
  - `GET /api/v1/admin/auth-audit/:id` (`ADMIN`, `SUPER_ADMIN`, `authUserIp`/`authUserIdentifier`):
    fetches a single audit record by UUID (`400` malformed UUID, `404` not found).
  - `DELETE /api/v1/admin/auth-audit/:id` (`SUPER_ADMIN` only via method-level `@Roles`,
    `authSensitiveIp`/`authSensitiveIdentifier`): deletes a single audit record (`204 No Content`,
    `404` if absent) and logs `AppLogger.securityEvent('admin.auth_audit_deleted', { actorId, targetAuditId })`.

