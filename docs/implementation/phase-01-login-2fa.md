# Phase 1 — TOTP Login 2FA

## Phase Objective

Require users with `twoFactorEnabled = true` to complete a second-factor challenge (RFC 6238 TOTP code or single-use Crockford Base32 recovery code) before receiving an access token, refresh session, or refresh cookie. Preserve the generic credential-failure contract and existing password-only login flow. (Supersedes the initial Email-OTP login 2FA design; `POST /auth/login/resend` and `OTPTypeEnum.LOGIN_OTP` have been removed.)

## Scope (Implemented Files)

- `src/modules/auth/services/login.service.ts`, `src/modules/auth/auth.service.ts`, `src/modules/auth/auth.controller.ts`, and `src/modules/auth/dtos/login-challenge.dto.ts`.
- `src/modules/auth/services/login-challenge.service.ts` with atomic Lua pending-state claim/release/consume scripts.
- `src/infrastructure/crypto/types/hashed-data.types.ts` (`HashPurpose.LOGIN_CHALLENGE`, `HashPurpose.TOTP_STATE`, `HashPurpose.RECOVERY_CODE`).
- `src/modules/totp/services/totp.service.ts` and `TotpCryptoService` (`otpauth` verification with single `Date.now()` evaluation and `last_used_step` replay guard).
- `src/modules/auth/guards/cookie-csrf.guard.ts` (`setsAuthCookie` includes `/auth/login/verify` and `/auth/login/recovery`).
- `src/i18n/{en,ar}/response.json` (`response.auth.loginChallengeIssued`, `response.auth.loginVerified`) and `src/i18n/{en,ar}/mail.json` (`TWO_FACTOR_NOTICE.RECOVERY_USED`, `RECOVERY_LOW_WARNING`).

## Detailed Design & Data Contracts

### HTTP contract

| Route | Request | Success |
| --- | --- | --- |
| `POST /auth/login` | `LoginDto` (`email`, `password`) | `200`. Without 2FA, returns token response and sets refresh cookie. With `twoFactorEnabled = true` and active TOTP credential, returns `{ requiresVerification: true, challengeId, expiresAt }` (`response.auth.loginChallengeIssued`) with no tokens or refresh cookie. Missing TOTP credential fails closed (`401`). |
| `POST /auth/login/verify` | `VerifyLoginDto` (`challengeId`, 6-digit `code`) | `200` (`response.auth.loginVerified`), issues one session, access token, and refresh cookie. |
| `POST /auth/login/recovery` | `VerifyLoginRecoveryDto` (`challengeId`, `recoveryCode`) | `200` (`response.auth.loginVerified`), consumes one recovery code, preserves existing active sessions, enqueues `recovery_used` security email, and issues one session and refresh cookie. |

Removed route: `POST /auth/login/resend` (returns `404`).

Branching occurs only after password verification, active status, and email-verification checks succeed. Unknown account, missing credential, wrong password, inactive/suspended user, unverified user, active identifier lock, and fail-closed missing TOTP credential (`twoFactorEnabled = true` without a `user_totp_credentials` row) all produce `401 AUTH_INVALID_CREDENTIALS`; fail-closed checks log `auth.two_factor_credential_missing` without incrementing `LoginAttemptService`.

### Redis Challenge & Second-Factor Verification

- `challengeId` uses 32 cryptographically random bytes encoded as `base64url` and hashed via `HashPurpose.LOGIN_CHALLENGE` in `LoginChallengeService`.
- Challenge state stores `{ userId, userAgentHash, issuedAt }` under shared Redis `{digest}` hash tags and expires per `LoginChallengeService` configuration. Never stores email, password, TOTP secrets, or tokens.
- On verification, `LoginService.completeChallengeLogin`:
  1. Atomically claims the challenge (`PENDING_STATE_SCRIPTS.claim`) and checks `userAgentHash`.
  2. Opens a PostgreSQL transaction locking user sessions (`lockUserSessions`), re-verifying active/verified/2FA status and `totpService.hasActiveCredential`, and invoking `totpService.verifyUserTotp` or `totpService.consumeRecoveryCode` **in the same transaction** as `AuthSessionIssuer.createSessionWithin`, `recordLogin`, and `enforceActiveSessionLimitInTransaction`.
  3. Finalizes activation via `AuthSessionIssuer.finalize` (consuming the challenge in `beforeActivation`; if `consume` returns `false` or Redis activation fails, compensates/revokes the session and returns `503` without tokens/cookie).
  4. On `verifyUserTotp` or `consumeRecoveryCode` failure, the transaction rolls back (preserving `last_used_step` or the recovery code) and the claim is released unless consumed.

### TOTP vs. Recovery Lockouts

- `totpService.verifyUserTotp`: uses per-user Redis keys (`{userDigest}:totp-failures`, `{userDigest}:totp-lock`) bounded by `TOTP_MAX_FAILED_ATTEMPTS` and `TOTP_LOCK_SECONDS`. Replaying the immediately accepted `matchedStep === last_used_step` throws `400 OTP_INVALID` without incrementing the failure counter; older steps (`matchedStep < last_used_step`) and invalid codes increment the failure counter.
- `totpService.consumeRecoveryCode`: uses independent per-user Redis keys (`{userDigest}:recovery-failures`, `{userDigest}:recovery-lock`) bounded by `RECOVERY_CODE_MAX_FAILED_ATTEMPTS` and `RECOVERY_CODE_LOCK_SECONDS`, so a TOTP lockout does not block recovery login.

### CSRF, Throttles, and Notifications

- `CookieCsrfGuard.setsAuthCookie` enforces allowed `Origin` on `/auth/login`, `/auth/login/verify`, and `/auth/login/recovery`.
- `/auth/login/verify` and `/auth/login/recovery` apply `authOtpVerifyIp` + `authChallengeIdentifier`.
- Successful `/auth/login/recovery` enqueues `MailJobName.SEND_TWO_FACTOR_NOTICE` (`variant: 'recovery_used'`, with `remainingCodesCount` and a low-code warning when `remainingCodesCount <= 2`) post-commit and logs enqueue failures with `recipientHash` only.

## Acceptance Criteria

- Password-only users receive immediate session tokens and refresh cookie.
- 2FA users receive no session, JTI, token, or cookie until TOTP or recovery verification passes; fail-closed triggers `401` without burning password failure counters when `user_totp_credentials` is absent.
- Concurrent verification on one `challengeId` issues at most one session; failed `createSessionWithin` rolls back `last_used_step` / recovery consumption and releases the challenge claim.
- Recovery login preserves existing active sessions and does not get blocked by TOTP lockouts.
- `POST /auth/login/resend` returns `404`.
