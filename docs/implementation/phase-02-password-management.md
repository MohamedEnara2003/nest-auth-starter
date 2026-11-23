# Phase 2 — Password Reset and Change

## Phase Objective

Implement reset request, token validation/confirmation, and authenticated password change using the existing credential hashing, pepper, session, mail, and revocation primitives. Make account-existence responses indistinguishable on reset request and invalidate sessions after a reset.

## Scope (Files to Create/Modify)

- Implement the three existing password-reset routes and `POST /auth/change-password` in `src/modules/auth/auth.controller.ts` and `src/modules/auth/auth.service.ts`; add a focused password-management service.
- Use the existing DTOs in `src/modules/auth/dtos/password-reset.dto.ts` and `src/modules/auth/dtos/change-password.dto.ts`; modify only if a validated contract change is required.
- Use the existing `PasswordResetTokenEntity` and repository; add/update repository operations and transaction support.
- Extend `src/infrastructure/mail/types/mail.types.ts`, producer/service/processor/templates, and both `src/i18n/en/mail.json` and `src/i18n/ar/mail.json`.
- Add `PASSWORD_RESET_TTL_SECONDS` to `src/config/env.schema.ts` and `.env.example`; update throttle definitions and tests.
- Add/update password, token, session-revocation, and mail integration tests.

## Detailed Design & Data Contracts

### HTTP contract

| Route                                | Input                                                                  | Success                                                                                                                                         |
| ------------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /auth/password-reset/request`  | Existing `RequestPasswordResetDto.email`                               | `202 Accepted` with identical generic body/message for every valid email, registered or not.                                                    |
| `POST /auth/password-reset/validate` | Existing `ValidatePasswordResetDto.token`                              | `200`; validates without consuming and returns no user details.                                                                                 |
| `POST /auth/password-reset/confirm`  | Existing token, `newPassword`, `confirmPassword`                       | `200` with existing `response.auth.passwordChanged` after atomic update and revocation.                                                         |
| `POST /auth/change-password`         | Existing current/new/confirm password DTO; authenticated `CurrentUser` | `200` with `response.auth.passwordChanged`; reauthenticate current password and revoke every other session while retaining the current session. |

Keep the request email normalization identical to login/signup (`trim().toLowerCase()`). Do not accept an arbitrary redirect URL; use the configured `APP_URL` and a fixed reset path. The entity's optional `redirectPath` remains unused unless separately designed and validated.

### Reset token and PostgreSQL contract

- Add `PASSWORD_RESET_TTL_SECONDS` (initial default 3600, positive integer) to the Zod schema and `.env.example`. Token expiry is `createdAt + TTL`.
- Generate a UUID locator and a cryptographically random secret; return an opaque `locator.secret` token. Store only `PepperService.hash(HashPurpose.RESET_TOKEN, secret)` (`token_hash` and `pepper_version`) in `password_reset_tokens`. The raw token must not enter PostgreSQL or logs.
- Use the existing constraints: unique `token_hash`; one unused row per user; 32-byte hash; positive pepper version; expiry after creation; safe/length-limited optional redirect. Before inserting a new reset token, mark the user's older unused token used within the same transaction so the partial unique index remains satisfied.
- On validation/confirmation, parse and bound the locator/token, fetch the row by locator, check `used_at IS NULL` and `expires_at > now()`, then recompute the peppered hash using the stored pepper version and compare in constant time.
- Confirmation must be concurrency-safe: hash the new password outside the DB lock if practical, then transactionally lock/revalidate the token row, mark it used, update the credential hash/version, and mark all user sessions revoked with `SessionRevokeReason.PASSWORD_RESET`. A second concurrent confirmation must fail without changing credentials.
- Commit DB token, credential, and session-row changes together. After commit, pass the returned session IDs through `SessionsService` / `SessionRevocationWriter` for the revocation fence and active-JTI deletion. Do not bypass DB-first ordering.

### Enumeration-resistant request and mail contract

Use a typed `MailJobName.SEND_PASSWORD_RESET` and bilingual reset-link template. To avoid a response difference caused by queue behavior, every syntactically valid reset request must enqueue the same job type: eligible accounts carry a short-lived token payload; unknown accounts carry no token and the processor performs no send. The endpoint must return the same `202`, response message, and headers for both cases. Add a response-time floor consistent with the existing 200ms signup floor; do not claim that a floor masks slower database/queue failures.

If enqueueing fails, return the same service-unavailable result for any email and log a structured internal event without email/token. If a token row was created before enqueue failure, conditionally mark it used. For secret-bearing mail jobs, remove completed and permanently failed job data promptly; do not log job payloads. Expire reset mail jobs at `PASSWORD_RESET_TTL_SECONDS * 1000`, not a generic longer mail age, so stale links are not delivered after expiry.

### Throttling, errors, and localization

- Request: `authPasswordResetIp` (`10/300s`) plus `authPasswordResetIdentifier` (`5/300s`, normalized email digest).
- Validate/confirm: `authPasswordResetIp` (`10/300s`) plus `authResetTokenIdentifier` (`5/300s`, digest only).
- Authenticated change: `authPasswordChangeIp` (`10/300s`) plus `authSensitiveIdentifier` (`5/300s`, verified user ID).
- Add corresponding positive-integer env settings and `.env.example` entries. No route should inherit every global named bucket accidentally.
- Reuse `AUTH_RESET_TOKEN_INVALID`, `AUTH_INVALID_CREDENTIALS`, `AUTH_WEAK_PASSWORD`, `AUTH_SESSION_ACTIVATION_FAILED`, and `SERVICE_UNAVAILABLE`; use generic error translations where appropriate. Add `error.auth.resetTokenInvalid` in both locales only if the shared `error.unauthorized` message is not sufficient.
- Reuse `response.auth.passwordResetRequested`, `passwordResetValidated`, and `passwordChanged` in English and Arabic.

## Security & Edge-Case Analysis

- Reset request must not vary by account existence in status, body, response headers, or message. Always attempt the same typed queue operation. Never return an account/user ID or whether an email is registered.
- Queue payloads temporarily contain the email and, for eligible accounts, the raw reset token because mail delivery requires them. Restrict access to Redis, avoid payload logging, set short retention, and remove secret-bearing jobs promptly.
- Enforce `PasswordField` validation and bounded input before hashing. Never log passwords, tokens, hashes, or credential records.
- Never allow token replay, expired-token confirmation, or concurrent double consumption. Keep token consumption and credential update in one DB transaction.
- Password reset revokes all sessions, including the current one. Password change requires a correct current password and revokes all other sessions; the current session remains active by explicit product contract.
- A user with 2FA enabled still follows the password-change contract in this phase. Fresh step-up MFA is not included unless separately approved.
- DB or queue failures must not produce a success-shaped response that hides failure. Any internal failure must be logged without PII/secrets.

## Step-by-Step Implementation Sequence

1. Add failing tests for identical reset-request responses, expiry, token replay, concurrent confirmation, and reset/change session revocation.
2. Add the validated TTL setting and migration-free repository operations using the existing token entity and its constraints.
3. Implement random locator/secret generation, purpose-separated peppered hashing, conditional old-token invalidation, and fixed configured URL construction.
4. Add the typed reset mail job, enqueuing the same job type for known and unknown emails, bilingual template, secret-safe retention, and per-job expiry.
5. Implement validate/confirm with transactional consumption, credential update, and DB session revocation, followed by the standard Redis writer path.
6. Implement current-password verification/change using the shared credential verification seam if available; otherwise create that seam before Phase 4 and 5 depend on it.
7. Add explicit reset/change throttles and localization, run focused suites, then the full build/lint/unit/integration/migration validation.

## Dependencies

- Existing Argon2id `HashingService`, versioned `PepperService`, `HashPurpose.RESET_TOKEN`, `password_reset_tokens` schema, and `APP_URL`.
- Existing typed BullMQ mail pipeline, `MailJobName`, bilingual mail renderer, and `MAIL_JOB_MAX_AGE_MS` handling.
- `SessionsService` and `SessionRevocationWriter` for revocation; no custom Redis fence writes.
- A shared credential verification seam is required before Phase 4/5 reauthentication; see [Phase 4](phase-04-user-profile-account.md).

## Testing Strategy & Acceptance Criteria

- Registered and unregistered reset requests both enqueue the same job type and return identical `202` status/body/message/headers. Unknown accounts never receive email.
- Reset tokens are unguessable, expire at the configured TTL, and only peppered hashes/version are persisted in PostgreSQL.
- Reset mail is localized in English/Arabic, stale jobs expire at the token TTL, and raw token/email do not appear in logs.
- Token validation does not consume; confirmation consumes once. Expired, used, malformed, and concurrent replay attempts cannot change credentials.
- Password reset updates the credential and marks every session revoked atomically in PostgreSQL, then invokes fence/delete through the normal writer.
- Password change rejects an incorrect current password uniformly, updates the password securely, retains only the current session, and uses `PASSWORD_CHANGE` revocation.
- Throttle tests prove IP/email/token/user buckets use digests and return 429 before expensive password hashing where applicable.
