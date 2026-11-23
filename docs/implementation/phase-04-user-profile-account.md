# Phase 4 — Profile and Account Deletion

## Phase Objective

Implement the authenticated profile read/update and account deletion routes using the current entity/DTO contract, a reusable credential-verification boundary, and transactional soft deletion plus session revocation.

## Scope (Files to Create/Modify)

- Implement `GET /users/me`, `PATCH /users/me`, and `DELETE /users/me` in `src/modules/users/users.controller.ts` and `src/modules/users/users.service.ts`.
- Reuse `UpdateProfileDto` and `ReauthenticateDto`; add `@CurrentUser()`, explicit response/status decorators, and throttles.
- Add a shared `CredentialVerificationService` seam. Prefer a small `CredentialsModule` under `src/modules/credentials/` that owns/export credential verification and the existing credential repository/entity; import it from Auth and Users rather than importing `AuthModule` into `UsersModule`.
- Add/update transaction/session service methods so user soft deletion and session-row revocation commit together, with Redis fencing after commit.
- Update any `SessionRevokeReason` persistence check/migration only if the standard reason must be corrected for deletion.
- Add unit and PostgreSQL/Redis integration tests.

## Detailed Design & Data Contracts

### Profile contracts

`GET /users/me` returns `200` and exactly the approved public fields:

```text
id, email, displayName, locale, role, status, twoFactorEnabled, createdAt
```

`PATCH /users/me` accepts only the existing `UpdateProfileDto`: optional `displayName` and `locale`. Return `200` with `response.users.profileUpdated`. Do not add edits for `email`, `role`, `status`, `twoFactorEnabled`, `phone`, or `avatarUrl` in this phase. Keep DTO validation and the entity's existing length/enum constraints.

`GET /users/me` returns `response.users.profileRetrieved`. Never return password/credential state, signup IP/geo, deletion metadata, tokens, or a raw TypeORM entity.

### Credential ownership and account deletion

Avoid the current module-cycle trap: `AuthModule` imports `UsersModule`, so `UsersModule` must not import `AuthModule` just to verify a password. Add a focused credential seam that reuses the current `HashingService`, `PepperService`, `UserCredentialEntity`, and `UserCredentialRepository` without introducing a generic repository interface. Both Auth and Users import the seam; no credential/hash logic is duplicated.

`DELETE /users/me` accepts existing `ReauthenticateDto.password`. After successful current-password verification:

1. In one PostgreSQL transaction, lock the user row, confirm the account is still eligible, set `status = deleted` and `deleted_at = now()`, and mark all active sessions revoked with the account-deletion reason/actor.
2. Commit before calling `SessionRevocationWriter` through `SessionsService` for each revoked ID.
3. Clear the current refresh cookie and return `204 No Content`.

The update must satisfy the existing `users_deleted_consistent` check: deleted status iff `deleted_at` is non-null. Reuse the existing soft-delete policy; do not hard-delete the user or erase the email in this phase. Ensure the bulk session-revocation method can accept the correct reason and return IDs for post-commit fencing instead of hardcoding `LOGOUT_ALL`.

### Throttles, errors, and localization

- Profile read/update: `authUserIp` (`60/60s`) plus `authUserIdentifier` (`30/60s`).
- Delete: `authSensitiveIp` (`10/300s`) plus `authSensitiveIdentifier` (`5/300s`).
- Track authenticated identity only after access-token verification; see the guard-order requirement in [README](README.md). Hash user IDs before using them in Redis throttle keys.
- Reuse `AUTH_INVALID_CREDENTIALS` for failed reauthentication, `RESOURCE_NOT_FOUND` only where an owned resource is genuinely absent, and the shared `error.*` messages. Do not expose credential details.
- Reuse `response.users.profileRetrieved` and `profileUpdated` in English/Arabic. `204` deletion needs no response-message key.

## Security & Edge-Case Analysis

- Require the global access-token guard and use `@CurrentUser()`; never accept the target user ID from the caller.
- Apply an explicit allowlist projection. Ignore/reject extra mutable fields according to the existing global DTO whitelist policy.
- Wrong current password returns the existing generic unauthorized credential response. Do not indicate whether a credential record is missing.
- The specified implementation uses password-only reauthentication even when `twoFactorEnabled` is true. This is a deliberate current boundary, not a claim that password-only step-up is equivalent to MFA. Requiring a fresh OTP would need an approved request/confirmation contract and is not part of this phase.
- Deletion is irreversible from the API perspective. Commit the user invariant and session revocations atomically; Redis failures are handled and alerted by the existing writer after the DB commit.
- Do not allow deletion retries to expose account existence; make already-deleted behavior consistent and avoid clearing a different user's cookie.

## Step-by-Step Implementation Sequence

1. Add failing profile contract tests proving only the approved fields are returned and only display name/locale can change.
2. Create and test the shared credential-verification module; rewire Auth without changing its login behavior, then import it from Users.
3. Implement authenticated profile reads and updates with DTO validation, ownership context, response messages, and user throttles.
4. Add a transaction method that updates deletion status/timestamp and session DB rows together, returning affected session IDs.
5. Verify the current password through the shared seam; after transaction commit, invoke the standard session revocation writer and clear the refresh cookie.
6. Add tests for concurrent deletion, wrong password, already deleted state, transaction rollback, and Redis fence failure logging.
7. Run targeted tests, then build, lint, unit, integration, and migration suites.

## Dependencies

- Existing `UserEntity`, `UserRepository`, `UpdateProfileDto`, `ReauthenticateDto`, and `users_deleted_consistent` constraint.
- Existing password hash/pepper services and credential repository; the shared seam prevents an Auth/Users module cycle.
- Existing transaction service, `SessionsService`, and `SessionRevocationWriter`.
- Phase 3's session projection/revocation contracts and Phase 2's password-change credential seam may be reused.

## Testing Strategy & Acceptance Criteria

- Unauthenticated requests are rejected by the existing guard; authenticated profile requests operate only on the current user.
- Profile response and patch behavior match the exact DTO/entity allowlist. Reserved fields remain unchanged.
- Password reauthentication is required; incorrect/missing credential does not mutate user or sessions.
- Account deletion sets both deleted status and timestamp atomically, satisfies the database check, revokes all sessions with the proper reason, runs Redis fencing after commit, clears the current refresh cookie, and returns 204.
- Transaction failure leaves both the user and session rows unchanged. Redis fence failures emit the existing structured alert without restoring DB-active sessions.
- Include concurrent deletion and authenticated-user throttle tests using real PostgreSQL/Redis where cross-store behavior matters.
