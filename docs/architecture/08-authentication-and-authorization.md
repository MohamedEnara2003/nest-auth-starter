# 08: Authentication and Authorization

See [diagrams/authentication-flow.md](diagrams/authentication-flow.md) for sequence diagrams of every major flow.

## Contents
- [Signup lifecycle](#signup-lifecycle)
- [Login and 2FA challenge](#login-and-2fa-challenge)
- [Access tokens, refresh rotation, and logout](#access-tokens-refresh-rotation-and-logout)
- [Cookies and CSRF protection](#cookies-and-csrf-protection)
- [Google OAuth (OIDC + PKCE)](#google-oauth-oidc--pkce)
- [Two-factor authentication and step-up reauthentication](#two-factor-authentication-and-step-up-reauthentication)
- [Authorization (roles, guards, super-admin)](#authorization-roles-guards-super-admin)
- [Extension seams](#extension-seams)
- [Protecting new endpoints](#protecting-new-endpoints)

## Signup lifecycle

Implemented in [signup.service.ts](../../src/modules/iam/auth/services/signup.service.ts) and [otp.service.ts](../../src/modules/iam/otp/otp.service.ts):
1. `POST /auth/signup/start` (`@RequireCaptcha()`): requests an email OTP via Redis Lua (`request-otp.lua`) and enqueues an email via `MailProducer`. Returns `202 Accepted` regardless of whether the email already exists (anti-enumeration).
2. `POST /auth/signup/verify`: atomically verifies the OTP (`verify-otp.lua`), issues a short-lived signup token stored in Redis (`REDIS_PREFIXES.SIGNUP_TOKEN`), and sets the `__Host-signup_token` cookie (`15` min TTL).
3. `POST /auth/signup/complete`: atomically claims the signup token (`claim-signup-token.lua`) so concurrent completions cannot race, creates `UserEntity` + `UserCredentialEntity` + `UserSessionEntity` inside `TransactionService.runInTransaction`, releases or consumes the claim, and runs `AuthSessionIssuer.finalize` in `afterCommit`.

## Login and 2FA challenge

Implemented in [login.service.ts](../../src/modules/iam/auth/services/login.service.ts), [login-attempt.service.ts](../../src/modules/iam/auth/services/login-attempt.service.ts), and [login-challenge.service.ts](../../src/modules/iam/auth/services/login-challenge.service.ts):
1. `POST /auth/login` (`@RequireCaptcha()`): checks progressive lockout in Redis (`login-attempt.lua`, doubling lock from `LOGIN_LOCK_BASE_SECONDS` up to `LOGIN_LOCK_MAX_SECONDS`). On unknown user, runs `verifyDummyPassword` so response timing stays uniform and returns a generic `401`.
2. If `twoFactorEnabled` is `false`: creates a session (enforcing `MAX_ACTIVE_SESSIONS` via `lockUserSessions` + revoking oldest with `MAX_SESSIONS_EXCEEDED`), activates Redis session state, sets the refresh cookie, and returns the access token.
3. If `twoFactorEnabled` is `true`: creates a single-use Redis challenge (`challengeId`) and returns it without issuing tokens.
4. `POST /auth/login/verify` (TOTP) or `POST /auth/login/recovery` (one-time recovery code): atomically claims the challenge (`claim-pending-state.lua`), verifies the second factor via `TotpService` (with its own Redis lockout in `totp-attempt.lua`), issues the session, and consumes the challenge.

## Access tokens, refresh rotation, and logout

- **Access tokens** ([custom-jwt.service.ts](../../src/infrastructure/jwt/custom-jwt.service.ts)):
  - Signed with **RS256** (`JWT_ALGORITHM = 'RS256'`, pinned on both sign and verify to prevent `alg=none` or algorithm-confusion attacks).
  - TTL: `10` minutes (`JWT_ACCESS_TTL_SECONDS = 600`).
  - Supports key rotation via `JWT_KID` and `JWT_PREVIOUS_PUBLIC_KEYS` (`Record<kid, publicKeyPem>`).
  - Standard claims: `sub` (userId), `sid` (sessionId), `role`, `jti`, `iss`, `aud`, `iat`, `exp`.
- **AccessTokenGuard** ([access-token.guard.ts](../../src/modules/iam/auth/guards/access-token.guard.ts)):
  - Runs globally on every route without `@Public()`.
  - Verifies the Bearer JWT, then fetches `AuthStateService.getSnapshot(sid)` from Redis.
  - Rejects with `401` if `authState.revoked === true`, `authState.activeJti === null`, or `authState.activeJti !== payload.jti`.
  - Fails closed with `503` if Redis is unavailable (`RedisUnavailableError`).
  - Populates `request.user = { userId, sessionId, role }` (`AuthenticatedUser`).
- **Refresh rotation** ([refresh.service.ts](../../src/modules/iam/auth/services/refresh.service.ts)):
  - `POST /auth/refresh` reads the opaque refresh token from the signed/HttpOnly refresh cookie (`COOKIE_NAME`), looks up the session by `refresh_token_locator`, and verifies the HMAC-SHA256 hash (`PepperService`, supporting previous pepper versions).
  - Rotates the refresh token hash, keeps `previous_refresh_token_hash` and `rotated_at`, updates `AuthStateService.setActiveJtiUnlessRevoked`, and sets a new cookie.
  - **Reuse detection:** If the presented token matches `previous_refresh_token_hash`: within `REUSE_GRACE_SECONDS` (default `20`s), concurrent requests are tolerated; outside the grace window, the entire session is revoked (`REUSE_DETECTED`), Redis is fenced (`markRevoked`), and `refresh_token_reused` is audited.
- **Logout & session revocation:** `POST /auth/logout` revokes the current session (`LOGOUT`), calls `AuthStateService.markRevoked(sid)` (TTL `JWT_ACCESS_TTL_SECONDS + 60`s), and clears the refresh cookie. `DELETE /sessions` / `DELETE /sessions/:id` revoke other/all sessions with `SessionRevocationWriter`.

## Cookies and CSRF protection

Configured in [cookie.service.ts](../../src/infrastructure/cookies/cookie.service.ts) and [cookie-csrf.guard.ts](../../src/modules/iam/auth/guards/cookie-csrf.guard.ts):
- All auth cookies are `httpOnly: true` and signed with `COOKIE_SECRET`:
  - Refresh cookie: `COOKIE_NAME` (`__Secure-iam_rt` when `COOKIE_SECURE=true`, `iam_rt` when `false`), `path: '/'`, `sameSite` from `COOKIE_SAME_SITE`.
  - Signup token cookie: `__Host-signup_token`, `15` min TTL, `sameSite: 'lax'`.
  - OAuth cookies: `oauth_tx` / `__Secure-oauth_tx` (`path: /api/v1/auth/oauth`) and `oauth_handoff` / `__Secure-oauth_handoff` (`path: /api/v1/auth/oauth/exchange`).
- **CookieCsrfGuard** (global `APP_GUARD` #1): On unsafe HTTP methods (not `GET`/`HEAD`/`OPTIONS`), if any auth cookie is present **or** `@RequireOriginCsrf()` is set, the `Origin` header must normalize to `APP_URL` or one of `CORS_ORIGINS`; otherwise it throws `403 AUTH_ORIGIN_REQUIRED`.

## Google OAuth (OIDC + PKCE)

Implemented in `src/modules/iam/oauth/` and [oauth-auth.service.ts](../../src/modules/iam/auth/services/oauth-auth.service.ts):
1. `GET /auth/oauth/google/authorize`: generates PKCE verifier + state, stores hashed state in Redis (`OAuthStateService`), sets the `oauth_tx` cookie, and redirects (`302`) to Google.
2. `GET /auth/oauth/google/callback`: validates state + `oauth_tx` cookie, exchanges the authorization code via `openid-client`, and either logs in / provisions the user or links the Google account (when initiated from `POST /users/me/oauth/google/link/start`). Sets the short-lived `oauth_handoff` cookie and redirects to `OAUTH_FRONTEND_REDIRECT_URL` (or `OAUTH_FRONTEND_LINK_REDIRECT_URL`).
3. `POST /auth/oauth/exchange`: consumes the `oauth_handoff` cookie once and returns the access token + refresh cookie.

## Two-factor authentication and step-up reauthentication

- **TOTP** ([totp.service.ts](../../src/modules/iam/totp/services/totp.service.ts)): Secrets are encrypted with AES-256-GCM (`EncryptionService`) and bound to `userId` via AAD. `last_used_step` prevents same-step TOTP replay. 10-character-style recovery codes are HMAC-hashed (`PepperService`) in `user_recovery_codes`.
- **Step-up verification:** Sensitive user actions (change password, email change, TOTP enable/disable, recovery code regeneration, OAuth link/unlink, account deletion) require recent credential verification (`CredentialVerificationService` with `step-up-attempt.lua` lockout) or a second-factor check (`second-factor-step-up.helper.ts`).

## Authorization (roles, guards, super-admin)

- **Roles:** `SystemRoleEnum` (`super_admin`, `admin`, `user`) in [roles.enum.ts](../../src/common/enums/roles.enum.ts).
- **Guards:**
  - `@Roles([SystemRoleEnum.ADMIN, SystemRoleEnum.SUPER_ADMIN])` + `@UseGuards(RolesGuard)` ([roles.guard.ts](../../src/common/guards/roles.guard.ts)).
  - `@AdminController('<subPath>')` ([admin-controller.decorator.ts](../../src/common/decorators/admin/admin-controller.decorator.ts)) bundles `@Controller('admin/<subPath>')`, `@UseGuards(RolesGuard)`, `@Roles([ADMIN, SUPER_ADMIN])`, `@ApiBearerAuth`, and `@ApiTags`.
- **Super-admin CLI:** `npm run init:super-admin` runs [initialize-super-admin.ts](../../src/scripts/super-admin/initialize-super-admin.ts) using `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASS`, `SUPER_ADMIN_NAME` to idempotently create/promote the initial `super_admin` outside HTTP.

## Extension seams

- `AUTH_CLAIMS_CONTRIBUTOR` ([auth-claims-contributor.interface.ts](../../src/infrastructure/jwt/auth-claims-contributor.interface.ts)): optional DI token allowing downstream adopters to inject custom access-token claims without modifying `CustomJwtService`. Reserved claims (`sub`, `sid`, `role`, `jti`, `iss`, `aud`, `iat`, `exp`) cannot be overwritten.

## Protecting new endpoints

- **Authenticated user endpoint:** Do nothing for auth (`AccessTokenGuard` is global); inject `@CurrentUser() user: AuthenticatedUser` and enforce resource ownership (`user.userId`) in the service/repository.
- **Public endpoint:** Add `@Public()`. If it mutates state using cookies, add `@RequireOriginCsrf()`.
- **Admin endpoint:** Use `@AdminController('<resource>')` (and `@Roles([SystemRoleEnum.SUPER_ADMIN])` on destructive super-admin-only routes).

**When to update this doc:** Whenever auth flows, token lifetimes, cookie names, CSRF rules, OAuth providers, or role guards change.
