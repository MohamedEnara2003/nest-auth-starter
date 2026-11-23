# Phase 5 — Email Change and TOTP 2FA Settings

## Phase Objective

Implement authenticated email change (with mandatory TOTP/recovery step-up when `twoFactorEnabled = true`) and authenticator-based TOTP 2FA lifecycle management (`/users/me/2fa/*`), including 10 single-use Crockford Base32 recovery codes and security notification emails. Legacy `/users/me/two-factor/*` Email-OTP 2FA endpoints and `OTPTypeEnum.{ENABLE_2FA, DISABLE_2FA}` have been removed.

## Scope (Implemented Files)

- `src/modules/users/users.controller.ts` & `src/modules/users/services/user-security.service.ts`:
  - `POST /users/me/email-change/request`
  - `POST /users/me/email-change/resend`
  - `POST /users/me/email-change/confirm`
  - `POST /users/me/2fa/enable/request`
  - `PATCH /users/me/2fa/enable/confirm`
  - `PATCH /users/me/2fa/disable`
  - `GET /users/me/2fa/recovery-codes/status`
  - `POST /users/me/2fa/recovery-codes/regenerate`
- DTOs: `RequestEmailChangeDto` (`email`, `password`, optional `code` XOR `recoveryCode`), `VerificationCodeDto` (`code`), `ReauthenticateDto` (`password`), `DisableTwoFactorDto` (`password`, required `code` XOR `recoveryCode`), `ReauthenticateWithTotpDto` (`password`, `code`), plus shared second-factor decorators (`src/common/decorators/validations/second-factor.decorator.ts`) and step-up helper (`src/modules/totp/helpers/second-factor-step-up.helper.ts`).
- `src/modules/totp/`: `TotpModule`, `TotpService`, `TotpCryptoService`, `UserTotpCredentialEntity`, `UserRecoveryCodeEntity`, and repositories.
- Mail notices: `SEND_EMAIL_CHANGED_NOTICE` (`old` and `new`) and `SEND_TWO_FACTOR_NOTICE` (`enabled`, `disabled`, `recovery_used`, `legacy_reset`) in `src/i18n/{en,ar}/mail.json`.

## Detailed Design & Data Contracts

### HTTP contracts

| Route | Input | Success |
| --- | --- | --- |
| `POST /users/me/email-change/request` | `RequestEmailChangeDto` (`email`, `password`, optional `code` / `recoveryCode`) | `202` (`response.users.emailChangeRequested`). Requires password; when `twoFactorEnabled = true`, also requires `code` XOR `recoveryCode` verified inside a user-locked DB transaction (`400 VALIDATION_FAILED` if missing/both). |
| `POST /users/me/email-change/resend` | Authenticated `@CurrentUser()` | `202` (`response.users.emailChangeResent`). Resends `UPDATE_EMAIL` OTP for pending email. |
| `POST /users/me/email-change/confirm` | `VerificationCodeDto` (`code`) | `200` (`response.users.emailChanged`). Updates email atomically, revokes other sessions (`SessionRevokeReason.EMAIL_CHANGED`), preserves current session, and notifies old + new addresses. |
| `POST /users/me/2fa/enable/request` | `ReauthenticateDto` (`password`) | `200` (`response.users.twoFactorSetupInitiated`). Returns `{ secret, otpauthUri, qrCodeDataUrl, expiresAt }`. Returns `409 TWO_FACTOR_ALREADY_ENABLED` if already enabled. Leaves `twoFactorEnabled = false` until confirmed. |
| `PATCH /users/me/2fa/enable/confirm` | `VerificationCodeDto` (`code`) | `200` (`response.users.twoFactorEnabled`). Returns `{ recoveryCodes }` (10 formatted codes shown once). Returns `400 TWO_FACTOR_SETUP_EXPIRED` if setup state is absent/expired, `409 TWO_FACTOR_ALREADY_ENABLED` if already enabled. |
| `PATCH /users/me/2fa/disable` | `DisableTwoFactorDto` (`password`, `code` XOR `recoveryCode`) | `200` (`response.users.twoFactorDisabled`). Returns `409 TWO_FACTOR_NOT_ENABLED` if disabled. Deletes TOTP credential & recovery codes, sets `twoFactorEnabled = false`, revokes other sessions (`SessionRevokeReason.TWO_FACTOR_DISABLED`), keeps current session, clears pending setup state, and enqueues `disabled` notice. |
| `GET /users/me/2fa/recovery-codes/status` | Authenticated `@CurrentUser()` | `200` (`response.users.recoveryCodesRetrieved`). Returns `{ remainingCount }`. |
| `POST /users/me/2fa/recovery-codes/regenerate` | `ReauthenticateWithTotpDto` (`password`, `code`) | `200` (`response.users.recoveryCodesRegenerated`). Returns `409 TWO_FACTOR_NOT_ENABLED` if disabled; replaces all recovery codes and returns `{ recoveryCodes }`. |

Removed routes: `/users/me/two-factor/enable/request`, `/users/me/two-factor/enable/confirm`, `/users/me/two-factor/disable` (all return `404`).

### Pending State, Persistence & Step-Up Security

- **Email-change pending state:** stored in Redis under `{userDigest}:email-change-state` (HMAC `HashPurpose.EMAIL_CHANGE`) with TTL `OTP_EXPIRATION_TIME`, scoped with `UPDATE_EMAIL` OTP (`scopeId = ${userId}:${operationId}`). On confirm, atomic claim/consume protects single-use execution, `users_email_uq` maps duplicate races to `409 AUTH_EMAIL_ALREADY_EXISTS`, and post-commit `SessionRevocationWriter` fences revoked sessions.
- **TOTP pending setup state:** encrypted via AES-256-GCM (`EncryptionService`, AAD bound to `userId`) and stored in Redis under `{userDigest}:totp-setup-state` (`HashPurpose.TOTP_STATE`) with TTL `TOTP_SETUP_TTL_SECONDS`. Claim/release/consume Lua scripts prevent concurrent confirms from creating duplicate credentials; failed DB writes release the claim so retries can succeed.
- **Step-up enforcement:** When `user.twoFactorEnabled === true`, `POST /users/me/email-change/request` requires password plus `code` XOR `recoveryCode` verified via `TotpService.verifyUserTotp` or `TotpService.consumeRecoveryCode` inside a user-locked PostgreSQL transaction. When `twoFactorEnabled === false`, no `code` or `recoveryCode` is required. Invalid codes increment the shared per-user TOTP or recovery failure counters (`TOTP_MAX_FAILED_ATTEMPTS` / `RECOVERY_CODE_MAX_FAILED_ATTEMPTS`) and roll back any transaction work.

### Throttles, errors, and localization

- `POST /users/me/email-change/request` & `/resend`: `authSensitiveIp`, `authOtpIp`, `authSensitiveIdentifier`.
- `POST /users/me/email-change/confirm` & `PATCH /users/me/2fa/enable/confirm`: `authOtpVerifyIp`, `authSensitiveIdentifier`.
- `POST /users/me/2fa/enable/request`, `PATCH /users/me/2fa/disable`, `POST /users/me/2fa/recovery-codes/regenerate`: `authSensitiveIp`, `authSensitiveIdentifier`.
- `GET /users/me/2fa/recovery-codes/status`: `authUserIp`, `authUserIdentifier`.
- All error codes (`TWO_FACTOR_ALREADY_ENABLED`, `TWO_FACTOR_NOT_ENABLED`, `TWO_FACTOR_SETUP_EXPIRED`, `VALIDATION_FAILED`), response messages, validation messages (`validation.codeXorRecovery.invalid`), and mail templates have matching `en` and `ar` translations.

## Acceptance Criteria

- Email change requires password (plus TOTP/recovery step-up when 2FA is enabled), verifies new email ownership via `UPDATE_EMAIL` OTP, maps uniqueness conflicts safely, fences other sessions, and notifies both addresses.
- TOTP enrollment validates setup codes before persisting encrypted secrets and 10 recovery codes, rejects duplicate setup with `409` and expired setup with `400`, and supports recovery code status/regeneration.
- Disable requires password + TOTP/recovery code, removes all TOTP/recovery records, revokes other sessions with `SessionRevokeReason.TWO_FACTOR_DISABLED`, preserves current session, and sends a `disabled` notice.
- Legacy Email-OTP 2FA endpoints return `404`.
