# Phase 3 — Session Listing and Revocation UX

## Phase Objective

Implement `GET /sessions` as a safe, current-user-only projection and align existing revocation routes so revoking the current session clears its refresh cookie. Preserve the existing DB-first revocation and ownership behavior.

## Scope (Files to Create/Modify)

- Implement `listSessions` in `src/modules/sessions/sessions.controller.ts` and `src/modules/sessions/sessions.service.ts`.
- Add a projection DTO/type under `src/modules/sessions/dtos/` (no entity serialization).
- Update `DELETE /sessions/:id` in the same controller to clear the cookie when the current session is successfully revoked.
- Reuse `SessionRepository`, `SessionsService`, `SessionRevocationWriter`, `CookieService`, `CurrentUser`, and `AuthThrottle`.
- Add unit and real PostgreSQL/Redis integration specs.

## Detailed Design & Data Contracts

### HTTP contracts

`GET /sessions` requires access-token authentication and returns `200` with the existing standard response wrapper and `response.sessions.listRetrieved`. Project only:

```text
id, isCurrent, ipAddress (masked or omitted), deviceInfo, createdAt, lastUsedAt, expiresAt
```

`deviceInfo` is a sanitized display projection, not the raw user-agent string. Never return refresh-token hashes, locators, pepper versions, prior token hashes, raw access tokens, revocation internals, or another user's records.

Preserve:

- `DELETE /sessions` with its existing `except_current` query behavior and `204`.
- `DELETE /sessions/:id` with its existing `204` and idempotent non-disclosure for a nonexistent/foreign session.
- Current-session revocation clears the refresh cookie; deleting another session does not.

### PostgreSQL query and Redis effects

Query only rows owned by `request.user.userId` where `revoked_at IS NULL` and `expires_at > now()`, ordered by `created_at DESC`. Select only the projection's necessary columns. Compute `isCurrent` by comparing the row ID to the authenticated `sessionId`. Mask IP at the service/projection boundary (for example, retain only a partial IPv4/IPv6 representation) or omit it consistently.

Revocation continues through `SessionsService`: PostgreSQL is updated first, then `SessionRevocationWriter.revokeMany` writes `auth:revoked:{sid}` and deletes `auth:at:{sid}` with its existing retries and security-level logging. The controller must not directly manipulate Redis keys.

### Throttles, errors, and localization

- List and existing session-delete routes keep `authSessionsIp` (`120/60s`). Add an authenticated-user digest bucket only if needed for per-user fairness; do not expose raw user IDs in Redis keys.
- No new error codes or error translations are required. Reuse `response.sessions.listRetrieved` in both locales.
- Unknown/foreign session deletion stays indistinguishable under the current no-content contract; do not turn it into an ownership oracle.

## Security & Edge-Case Analysis

- Always scope the query and revocation by authenticated user ID; never trust a user ID in the request body or query.
- Return empty arrays for users with no active sessions. Do not return expired/revoked sessions unless a separately approved product contract adds history.
- Do not serialize TypeORM entities or accidentally include credential/refresh fields.
- Clear the cookie only when the requested session is the authenticated current session and revocation succeeded. Preserve `except_current` semantics for bulk revocation.
- A Redis fence failure is handled by the existing writer and its security alert; do not claim a new revocation implementation guarantees more than the existing documented fence behavior.

## Step-by-Step Implementation Sequence

1. Add failing tests for user scoping, active-only filtering, projection fields, masking, and absence of secrets.
2. Implement the minimal select/projection and controller's `@CurrentUser()` binding.
3. Add `@ResponseMessage('response.sessions.listRetrieved')` and retain `@AuthThrottle('authSessionsIp')`.
4. Update single-session deletion to receive a passthrough reply and clear only the current refresh cookie after successful ownership-scoped revocation.
5. Add integration tests for current/other/foreign/missing sessions and verify DB-first Redis fence/delete effects.
6. Run targeted tests, then build, lint, unit, integration, and migration suites.

## Dependencies

- Existing `AuthenticatedUser` (`userId`, `sessionId`) and global access-token guard.
- Existing `SessionsService`, session repository/entity, `SessionRevocationWriter`, and `CookieService`.
- Phase 1/2 may add session revocation reasons or password-driven revocation; keep the list projection compatible with those rows.

## Testing Strategy & Acceptance Criteria

- Authenticated list returns only unrevoked, unexpired sessions for that user and marks exactly the current session.
- Projection contains only the approved fields; IP is masked or omitted and no token/hash/locator data leaks.
- Foreign/missing session deletion is a 204 no-op and cannot revoke another user's session.
- Deleting the current session clears the refresh cookie with existing attributes; deleting another session leaves it untouched.
- Bulk deletion preserves `except_current` behavior, DB-first state, revocation fence, and active-JTI removal.
- Integration coverage uses real PostgreSQL and Redis for ownership and revocation-path behavior.
