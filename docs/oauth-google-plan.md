# Google OAuth 2.0 / OpenID Connect (OIDC) Implementation Plan

**Project:** `nest-auth-starter`  
**Target Stack:** NestJS v12 (`@nestjs/platform-fastify`), TypeORM + PostgreSQL, `ioredis` + Lua scripts, BullMQ, Zod, Vitest, Node.js `v24.20.0` (ESM `nodenext`, TypeScript `6.0.2`)  
**OIDC Library:** `openid-client` v6 (ESM-native, Web Crypto, functional API)  
**Prerequisite:** Requires **TOTP Stage 4** (and Stage 5 step-up hardening) deployed — depends on `TotpService`, `hasActiveCredential`, `verifySecondFactorStepUp`, and `1770000000003-AddTotpAndRecoveryCodes`.  
**Status:** Approved Architecture

---

## 1. Executive Summary

This document specifies the approved, codebase-grounded architecture for implementing **Google OAuth 2.0 / OpenID Connect (OIDC)** sign-in, account provisioning, linked-account listing, explicit account linking, and safe unlinking in `nest-auth-starter` using **`openid-client` v6**.

### Key Architectural Principles
1. **OIDC Identity-Only (No Provider Token Storage):** Google `access_token` and `refresh_token` are never persisted. Only the verified OIDC identity (`sub`, normalized `provider_email` display metadata, `last_login_at`) is stored in `user_oauth_accounts`. `users.email` is **never** synced with Google after initial provisioning/linking; `provider_subject` (`sub`) is the sole immutable lookup key.
2. **Defense-in-Depth Redirect & State Security:** Every authorization request uses **PKCE (`S256`)**, cryptographic `state`, OIDC `nonce`, mandatory `prompt: 'select_account'`, an atomic single-use Redis state machine (`PENDING_STATE_SCRIPTS`), and an `HttpOnly` `SameSite=Lax` browser-binding cookie to defeat Login CSRF, authorization-code interception, and callback replay.
3. **Zero Tokens in Redirect URLs (`#code` Fragment Handoff):** The OAuth callback never puts JWTs in URLs. On login success, it issues a short-lived (60 s), single-use, cookie-and-UA-bound opaque `handoffCode` in the **URL fragment only** (`#code=<handoffCode>`) with `Referrer-Policy: no-referrer` and `Cache-Control: no-store`. The SPA strips the fragment via `history.replaceState` and exchanges the code at `POST /api/v1/auth/oauth/exchange` (Origin-checked by `CookieCsrfGuard`) to receive the exact same `SessionTokenResult` or `LoginChallengeResult` contract as `POST /auth/login`.
4. **Strict Anti-Takeover Linking Policy (Option A):** Public OAuth login never auto-links to existing accounts (active verified, active unverified, suspended, or deleted). Existing users must sign in with password (+ TOTP 2FA if enabled) and initiate linking via `POST /api/v1/users/me/oauth/:provider/link/start`, which requires current-password (+ TOTP/recovery step-up) re-authentication so a stolen short-lived access token cannot attach a persistent attacker backdoor.
5. **TOTP 2FA & Session Continuity:** Existing users with `two_factor_enabled = true` still complete the app's TOTP/recovery challenge (`POST /auth/login/verify` or `/auth/login/recovery`) after Google OIDC verification, reusing `LoginChallengeService`, `TotpService`, and `AuthSessionIssuer` with zero duplicated token or revocation logic.
6. **Zero Module Cycles:** `OAuthModule` (`src/modules/oauth/`) owns strictly provider/OIDC/state/persistence primitives (`GoogleOidcClientService`, `OAuthStateService`, `UserOAuthAccountRepository`, `OAuthAccountService`), while `OAuthAuthService` lives in `AuthModule` and link-start/unlink orchestration lives in `UserSecurityService` inside `UsersModule`.

---

## 2. Current Codebase Investigation & Gaps Identified

### 2.1 Existing Assets Ready to Reuse

| Area | Existing File(s) | Verified Codebase State |
|---|---|---|
| Entity & Table | [user-oauth-account.entity.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/modules/auth/entities/user-oauth-account.entity.ts), [1769999999999-InitialAuthSchema.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/infrastructure/database/migrations/1769999999999-InitialAuthSchema.ts) | Table `user_oauth_accounts` already exists with `user_id` (`FK ON DELETE CASCADE`), `provider` (`CHECK IN ('google')`), `provider_subject` (`1..255`), `provider_email` (`nullable, lowercase <= 320`), `last_login_at`, `UNIQUE(provider, provider_subject)`, and `UNIQUE(user_id, provider)`. |
| `users` Table Columns | [user.entity.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/modules/users/entities/user.entity.ts) | `avatar_url` exists (`nullable`, `<= 2048`), but is **not** projected in `UserProfile` and **not** accepted by `CreateUserParams`; Google `picture` URLs will **not** be stored (avoids third-party tracking/hotlinking leaks and stale URLs). `display_name` is nullable (`<= 100` chars); OAuth provisioning trims/truncates Google `name` to `<= 100` chars (or `null` if blank). |
| Signup Verification State | [signup.service.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/modules/auth/services/signup.service.ts) | Password signup stages pending signups solely in Redis and only inserts into `users` on `signupComplete` with `markEmailVerified: true`. However, `users.email_verified_at` is nullable (e.g., seeded/admin rows), so defensive `emailVerifiedAt !== null` checks remain enforced, and any existing `active` row (verified or unverified) matching an OAuth email is rejected with `account_link_required` (never promoted or overwritten). |
| Repository | [user-oauth-account.repository.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/modules/auth/repositories/user-oauth-account.repository.ts) | Extends `BaseRepository<UserOAuthAccountEntity>`; currently has no domain query methods. |
| Provider Enum | [auth-provider.enum.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/modules/auth/enums/auth-provider.enum.ts) | `OAuthProvider.GOOGLE = 'google'`. |
| Controller Stubs | [auth.controller.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/modules/auth/auth.controller.ts#L194-L204), [users.controller.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/modules/users/users.controller.ts#L148-L156) | 4 fail-closed `501 Not Implemented` stubs: `GET /auth/oauth/:provider/authorize`, `GET /auth/oauth/:provider/callback`, `GET /users/me/oauth`, `DELETE /users/me/oauth/:provider`. |
| Env Validation | [env.schema.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/config/env.schema.ts#L315-L321) & [L496-L510](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/config/env.schema.ts#L496-L510) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_CALLBACK_URL` already validated with all-or-nothing cross-field checks. |
| Error Codes & i18n | [error-code.enum.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/exceptions/error-code.enum.ts#L12-L15), [en/response.json](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/i18n/en/response.json#L27) | `AUTH_OAUTH_STATE_INVALID`, `AUTH_OAUTH_FAILED`, `AUTH_OAUTH_EMAIL_UNVERIFIED`, `AUTH_OAUTH_EMAIL_MISSING`, and `response.users.linkedAccountsRetrieved` (`en`/`ar`) already exist. |
| Migrations Baseline | [1770000000003-AddTotpAndRecoveryCodes.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/infrastructure/database/migrations/1770000000003-AddTotpAndRecoveryCodes.ts), [1770000000004-ResetLegacyEmailOtpTwoFactor.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/infrastructure/database/migrations/1770000000004-ResetLegacyEmailOtpTwoFactor.ts) | `1770000000003` already exists and sets `user_sessions_reason_valid` to include `'two_factor_disabled'`. The new `oauth_unlinked` migration (`1770000000005-AddOAuthUnlinkedSessionRevokeReason`) extends that exact constraint list to include both `'two_factor_disabled'` and `'oauth_unlinked'`. |
| Session, Lua & HTTP Primitives | [auth-session-issuer.service.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/modules/auth/services/auth-session-issuer.service.ts), [pending-state.scripts.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/infrastructure/redis/lua/pending-state.scripts.ts), [response-message.decorator.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/decorators/response-message.decorator.ts), [auth-no-store.hook.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/utils/auth-no-store.hook.ts) | `AuthSessionIssuer` owns session issuance/fencing; `PENDING_STATE_SCRIPTS` owns atomic claim/release/consume; `@SkipResponseWrap()` bypasses JSON wrapping for `302` redirects; `installAuthNoStoreHook` forces `Cache-Control: no-store` on `/api/v1/auth/*` and `/api/v1/users/*`. |

### 2.2 Concrete Bugs & Architectural Gaps Resolved by This Plan

1. **Callback URL Mismatch in Env Templates:** `.env.example` and `.env.test` currently set `GOOGLE_CALLBACK_URL=http://localhost:3000/api/v1/auth/google/callback`, whereas `AuthController` routes callbacks to `/api/v1/auth/oauth/:provider/callback` (`/${API_PREFIX}/auth/oauth/google/callback`). Both env files and `env.schema.ts` validation will be corrected.
2. **Module Cycle Prevention (`AuthModule` → `UsersModule`):** `UserOAuthAccountEntity` and `UserOAuthAccountRepository` currently reside inside `AuthModule`. Moving OAuth primitives into `OAuthModule`, keeping `OAuthAuthService` inside `AuthModule`, and keeping link/unlink orchestration inside `UserSecurityService` (`UsersModule`) avoids all circular dependencies.
3. **Re-Authenticated Link Initiation Route:** Top-level browser navigations cannot carry `Authorization: Bearer <token>`, and a stolen short-lived access token must not attach a persistent attacker Google account. Adding `POST /api/v1/users/me/oauth/:provider/link/start` with current-password (+ TOTP/recovery step-up) verification closes both gaps.
4. **Passwordless (OAuth-Only) User Lifecycle:** `PasswordManagementService.confirmPasswordReset` currently rejects when `user_credentials` is absent ([password-management.service.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/modules/auth/services/password-management.service.ts#L192-L196)), and `UserProfile` does not expose `hasPassword`. Both ship together with public OAuth login in merged Stage 3+4 so passwordless users are never deployed in a broken state.
5. **Soft-Delete Cleanup:** `ON DELETE CASCADE` on `user_oauth_accounts` does not fire on soft deletion (`status = 'deleted'`). `UsersService.deleteAccount` and `setStatus(DELETED)` will delete `user_oauth_accounts` rows inside the soft-delete transaction.
6. **Request URL Query String Logging Leak:** [all-exception.filter.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/filters/all-exception.filter.ts#L170-L178) logs `path: request.url` (which in Fastify includes `?code=...&state=...`), and [logger.service.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/logger/logger.service.ts#L98-L102) does not run `redactString` on non-sensitive string fields inside objects. Stage 1 strips query strings in `AllExceptionFilter` and applies `redactString` to all string values in `AppLogger`.
7. **Existing `501` Placeholder Tests:** `test/auth-http.int-spec.ts` ([L680-L813](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/test/auth-http.int-spec.ts#L680-L813)) will be updated in Stage 3+4 to test the implemented OAuth endpoints and disabled-provider (`404` / `provider_unavailable`) behavior.

---

## 3. Target Architecture & Module Graph

```mermaid
flowchart LR
  AuthModule["AuthModule\n(AuthController, OAuthAuthService,\nAuthSessionIssuer, LoginChallengeService)"] --> OAuthModule
  AuthModule --> UsersModule
  AuthModule --> SessionsModule
  AuthModule --> TotpModule
  AuthModule --> CredentialsModule
  AuthModule --> MailModule

  UsersModule["UsersModule\n(UsersController, UserSecurityService,\nUsersService)"] --> OAuthModule
  UsersModule --> CredentialsModule
  UsersModule --> TotpModule
  UsersModule --> SessionsModule
  UsersModule --> MailModule

  OAuthModule["OAuthModule (NEW — Primitives Only)\n(GoogleOidcClientService, OAuthStateService,\nOAuthAccountService, UserOAuthAccountRepository)"] --> CryptoModule
  OAuthModule --> RedisModule
  OAuthModule --> DatabaseModule
```

> [!IMPORTANT]
> **Strict Cycle-Free Ownership:**
> - **`OAuthModule` (`src/modules/oauth/`)** does **not** import `AuthModule`, `UsersModule`, `SessionsModule`, `CredentialsModule`, `TotpModule`, or `MailModule`. It owns only OIDC protocol handling, Redis state/handoff storage, and `user_oauth_accounts` persistence primitives.
> - **`OAuthAuthService`** lives in **`AuthModule`** (`src/modules/auth/services/oauth-auth.service.ts`) because it orchestrates `AuthSessionIssuer`, `LoginChallengeService`, `UsersService`, `SessionsService`, `TotpService`, and `OAuthModule`.
> - **Link-start and unlink orchestration** live in **`UserSecurityService`** (`src/modules/users/services/user-security.service.ts`) alongside `disableTotp` — reusing `CredentialVerificationService`, `verifySecondFactorStepUp`, `SessionsService`, `MailProducer`, and `OAuthModule`.

### File Layout

```text
src/modules/oauth/
├── oauth.module.ts
├── constants/
│   └── oauth.constants.ts               # Cookie names, API_PREFIX cookie paths, Google issuer URL, error allowlist
├── dtos/
│   ├── oauth-callback-query.dto.ts      # code, state, error, error_description, iss
│   ├── oauth-exchange.dto.ts            # code (handoffCode)
│   └── oauth-provider-param.dto.ts      # Validates :provider against OAuthProvider enum
├── entities/
│   └── user-oauth-account.entity.ts     # Relocated from src/modules/auth/entities/
├── interfaces/
│   └── oauth.interface.ts               # VerifiedOidcProfile, OAuthTxState, OAuthHandoffState, LinkedAccountView
├── repositories/
│   └── user-oauth-account.repository.ts # Relocated from src/modules/auth/repositories/ + domain methods
└── services/
    ├── google-oidc-client.service.ts    # openid-client v6 discovery cache, PKCE URL builder, code exchange
    ├── oauth-state.service.ts           # Redis state/handoff lifecycle using PENDING_STATE_SCRIPTS + HMAC keys
    └── oauth-account.service.ts         # Thin persistence primitives: listForUser, linkAccount, unlinkAccount, removeAllForUser

src/modules/auth/
└── services/
    └── oauth-auth.service.ts            # Public authorize/callback/exchange orchestration (lives in AuthModule)

src/modules/users/
├── dtos/
│   └── oauth-reauthenticate.dto.ts      # Shared for link/start and unlink (password + optional code XOR recoveryCode)
└── services/
    └── user-security.service.ts         # Adds listLinkedAccounts, startOAuthLink, unlinkOAuthAccount
```

> [!NOTE]
> **Entity Relocation & Schema Parity:** `src/infrastructure/database/data-source.ts` already uses `entities: ['dist/**/*.entity.js']` and `DatabaseModule` uses `autoLoadEntities: true`, so moving `UserOAuthAccountEntity` to `src/modules/oauth/entities/` is discovered automatically after build. Stage 2 must update all imports of `UserOAuthAccountEntity` / `UserOAuthAccountRepository` (including `AuthModule` and tests) and verify `npm run test:migrations` reports zero schema diff.

---

## 4. `openid-client` v6 Integration Design

### 4.1 Package & Runtime Compatibility
- **Install:** `npm i openid-client` (v6.8.7+, pure ESM, bundled TypeScript types, Web Crypto / Node 24 native `fetch`).
- Verify clean compatibility with `"type": "module"`, `"moduleResolution": "nodenext"`, `unplugin-swc`, Vitest, and `oxlint --type-aware`.

### 4.2 `GoogleOidcClientService` Implementation Pattern

```ts
import * as oidc from 'openid-client';
```

1. **Lazy, Concurrency-Safe Discovery Cache (Bounded Timeouts, Zero Retries):**
   - Do **not** run network discovery in `onModuleInit()` / `bootstrap()`.
   - Cache the discovered `oidc.Configuration` in memory (`OAUTH_DISCOVERY_CACHE_TTL_MS = 6 * 60 * 60 * 1000`) and deduplicate concurrent discovery calls with a single in-flight `Promise`.
   - Pass a custom `oidc.customFetch` wrapper using `AbortSignal.timeout(timeoutMs)` with **no HTTP retries**:
     - Discovery timeout: `OAUTH_DISCOVERY_TIMEOUT_MS` (default `5000 ms`, max `10000 ms`).
     - Token exchange timeout: `OAUTH_HTTP_TIMEOUT_MS` (default `8000 ms`, max `10000 ms`).
     - Combined worst-case (`5 s + 8 s = 13 s`) stays strictly below the **30 s** Redis `claim-pending-state.lua` lease so an in-flight callback can never lose its lock before completing or releasing cleanly.
   - Support an optional test-only configuration flag (`allowInsecureRequests: true` via `oidc.allowInsecureRequests` execute option, permitted **only when `NODE_ENV === 'test'`** and custom issuer URL is supplied) so an in-process HTTP mock OIDC server can test real `openid-client` verification end-to-end.
   - When `GOOGLE_CLIENT_ID` is unset, `isConfigured()` returns `false`.

2. **Authorization URL Construction:**
   ```ts
   const codeVerifier = oidc.randomPKCECodeVerifier();
   const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
   const state = oidc.randomState();
   const nonce = oidc.randomNonce();

   const authorizationUrl = oidc.buildAuthorizationUrl(config, {
     redirect_uri: this.callbackUrl,
     scope: 'openid email profile',
     code_challenge: codeChallenge,
     code_challenge_method: 'S256',
     state,
     nonce,
     prompt: 'select_account', // Mandatory for predictable multi-account UX
   });
   ```

3. **Callback Verification & Claim Extraction:**
   - Reconstruct `currentUrl` from the **configured** `GOOGLE_CALLBACK_URL` base (origin + pathname) + ONLY the incoming request's raw query string (never trust `Host` or `X-Forwarded-Host`).
   - Execute:
     ```ts
     const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
       pkceCodeVerifier: txState.codeVerifier,
       expectedState: rawState,
       expectedNonce: txState.nonce,
       idTokenExpected: true,
     });
     const claims = tokens.claims();
     ```
   - `authorizationCodeGrant` cryptographically validates `state`, `iss` (RFC 9207), PKCE `code_verifier`, RS256 ID token signature against Google's JWKS, `iss`, `aud`, `exp`, `iat`, and `nonce`.
   - **Application-level claim validation:**
     - `sub`: non-empty string, `1..255` chars → else `AUTH_OAUTH_FAILED`.
     - `email`: non-empty string → else `AUTH_OAUTH_EMAIL_MISSING`.
     - `email_verified === true` (strict boolean `true`) → else `AUTH_OAUTH_EMAIL_UNVERIFIED`.
     - Normalize `email = claims.email.trim().toLowerCase()`; validate length `<= 320` and `users_email_format` regex.
     - `displayName`: if `typeof claims.name === 'string'` and `claims.name.trim().length > 0`, truncate to `<= 100` chars; else `null` (satisfies `users_display_name_length` without rejecting non-ASCII/single-word Google names).
     - `locale`: map Google `locale` starting with `ar` (case-insensitive) → `SupportedLanguage.AR`, otherwise `SupportedLanguage.EN`.
     - **Do NOT extract or store `picture` / `avatarUrl`:** `users.avatar_url` remains `null` to avoid third-party tracking/hotlinking leaks and stale external URLs.
   - Discard `tokens.access_token`, `tokens.refresh_token`, and `tokens.id_token` immediately.

---

## 5. End-to-End Flows & Sequence Diagrams

### 5.1 Public Sign-In / Sign-Up Flow (with Optional TOTP 2FA)

```mermaid
sequenceDiagram
  autonumber
  participant Browser as Browser / SPA (Same-Site)
  participant API as NestJS API
  participant Redis as Redis (Lua Scripts)
  participant Google as Google OIDC
  participant PG as PostgreSQL

  Browser->>API: GET /{API_PREFIX}/auth/oauth/google/authorize
  alt Provider disabled or discovery fails
    API-->>Browser: 302 {OAUTH_FRONTEND_REDIRECT_URL}#error=provider_unavailable|failed<br/>Cache-Control: no-store, Referrer-Policy: no-referrer
  else Configured & healthy
    API->>Redis: SET auth:{hmac(state)}:oauth-state (mode=login, plaintext codeVerifier, nonce, bindingHash, TTL=300s)
    API-->>Browser: 302 Location: accounts.google.com/o/oauth2/v2/auth (prompt=select_account)<br/>Set-Cookie: oauth_tx=<browserBinding> (HttpOnly, SameSite=Lax, Path=/{API_PREFIX}/auth/oauth)<br/>Cache-Control: no-store
  end

  Browser->>Google: User selects account & consents
  Google-->>Browser: 302 /{API_PREFIX}/auth/oauth/google/callback?code=...&state=... (or ?error=access_denied&state=...)

  Browser->>API: GET /{API_PREFIX}/auth/oauth/google/callback (Cookie: oauth_tx)
  API->>Redis: Claim state + verify oauth_tx cookie matches bindingHash (timingSafeEqual)
  alt error=access_denied (with valid state & cookie)
    API->>Redis: Consume state
    API-->>Browser: 302 {OAUTH_FRONTEND_REDIRECT_URL}#error=access_denied (clear oauth_tx, Referrer-Policy: no-referrer)
  else Valid code & state
    API->>Google: openid-client authorizationCodeGrant (PKCE + client_secret + nonce + JWKS, no retries)
    Google-->>API: Verified ID Token claims (sub, email, email_verified=true)
    API->>Redis: Consume state (PENDING_STATE_SCRIPTS.consume)
    API->>PG: Tx: resolve existing link OR provision new user + link (23505-mapped)
    API->>Redis: SET auth:{hmac(handoffCode)}:oauth-handoff (userId, provider, bindingHash, uaHash, TTL=60s)
    API-->>Browser: 302 Location: {OAUTH_FRONTEND_REDIRECT_URL}#code=<handoffCode><br/>Set-Cookie: oauth_handoff=<handoffBinding> (HttpOnly, SameSite=Lax, Path=/{API_PREFIX}/auth/oauth/exchange)<br/>Clear oauth_tx, Cache-Control: no-store, Referrer-Policy: no-referrer
  end

  Note over Browser: SPA reads window.location.hash, immediately calls history.replaceState to strip #code

  Browser->>API: POST /{API_PREFIX}/auth/oauth/exchange { code } (Origin + credentials: include + Cookie: oauth_handoff)
  API->>API: CookieCsrfGuard validates Origin
  API->>Redis: Claim handoffCode + verify oauth_handoff bindingHash + uaHash
  API->>PG: Tx: lockUserSessions(userId) + re-check user.status=ACTIVE & emailVerifiedAt!=null
  alt user.twoFactorEnabled === true
    API->>PG: Check totpService.hasActiveCredential(userId, em) (fail-closed 401 if absent)
    API->>Redis: Consume handoffCode + LoginChallengeService.create(userId, uaHash)
    API-->>Browser: 200 { requiresVerification: true, challengeId, expiresAt } (clear oauth_handoff, no session/cookie)
  else user.twoFactorEnabled === false
    API->>PG: Same Tx: createSessionWithin + recordLogin + enforceActiveSessionLimit
    API->>Redis: AuthSessionIssuer.finalize (beforeActivation: consume handoffCode; activate JTI)
    API-->>Browser: 200 { accessToken, expiresAt } + Set-Cookie refresh token (clear oauth_handoff)
  end
```

#### Account Resolution & PostgreSQL `23505` Handling on Login Callback

Inside the callback resolution transaction:
1. Lookup `user_oauth_accounts` by `(provider = 'google', provider_subject = sub)`:
   - **Found:** Load owning `UserEntity`.
     - If `status === SUSPENDED` → redirect `#error=account_suspended`.
     - If `status === DELETED` → redirect `#error=account_unavailable`.
     - If `status !== ACTIVE || !emailVerifiedAt` → redirect `#error=account_unavailable`.
     - Update `user_oauth_accounts.last_login_at = now()` and refresh `user_oauth_accounts.provider_email = normalizedEmail` (`users.email` is **never** modified).
     - Proceed to mint `handoffCode`.
2. **Not found by `sub`:** Lookup `users` by `email = normalizedEmail`:
   - **Existing user found (Option A — Strict No Auto-Link):**
     - If `status === SUSPENDED` → redirect `#error=account_suspended`.
     - If `status === DELETED` → redirect `#error=account_unavailable` (consistent with `users_email_uq` reserving deleted emails).
     - If `status === ACTIVE` (whether `emailVerifiedAt` is non-null or null — never promote or overwrite an unverified row) → redirect `#error=account_link_required`.
   - **No existing user:** Provision new passwordless `UserEntity` (`email: normalizedEmail`, `emailVerifiedAt: new Date()`, `displayName`, `locale`, `geo` if enabled, `avatarUrl: null`) + insert `UserOAuthAccountEntity` (`lastLoginAt: new Date()`) in the same transaction.
3. **Concurrent `23505` Unique-Constraint Mapping:**
   - `user_oauth_accounts_provider_subject_uq` → retry resolution as existing login (handles concurrent first-login race).
   - `users_email_uq` → redirect with `#error=account_link_required`.
   - `user_oauth_accounts_user_provider_uq` → return `409 AUTH_OAUTH_ALREADY_LINKED` (on `mode: 'link'`).

### 5.2 Authenticated Account Linking Flow

```mermaid
sequenceDiagram
  autonumber
  participant SPA as Authenticated SPA (Same-Site)
  participant API as NestJS API (UserSecurityService)
  participant Redis as Redis
  participant Google as Google OIDC
  participant PG as PostgreSQL

  SPA->>API: POST /{API_PREFIX}/users/me/oauth/google/link/start<br/>(Bearer JWT + Origin + credentials: include + { password, code? / recoveryCode? })
  API->>API: Verify active verified user & provider configured (404 if unset)
  API->>API: Check Google not already linked (409 AUTH_OAUTH_ALREADY_LINKED)
  API->>PG: Verify password (Argon2 outside DB lock); if twoFactorEnabled, lockUserSessions + verifySecondFactorStepUp
  API->>Redis: SET auth:{hmac(state)}:oauth-state (mode=link, userId, plaintext codeVerifier, nonce, bindingHash, TTL=300s)
  API-->>SPA: 200 { authorizationUrl, expiresAt } + Set-Cookie oauth_tx (HttpOnly, SameSite=Lax, Path=/{API_PREFIX}/auth/oauth)

  SPA->>Google: window.location.assign(authorizationUrl)
  Google-->>SPA: 302 /{API_PREFIX}/auth/oauth/google/callback?code=...&state=...
  SPA->>API: GET /{API_PREFIX}/auth/oauth/google/callback (Cookie: oauth_tx)
  API->>Redis: Claim state + verify oauth_tx binding + exchange code with Google + consume state
  API->>PG: Tx: lockUserSessions(userId) + verify user active & verified + INSERT user_oauth_accounts
  API->>API: Enqueue post-commit MailJobName.SEND_OAUTH_NOTICE (variant=linked)
  API-->>SPA: 302 {OAUTH_FRONTEND_LINK_REDIRECT_URL}#status=linked<br/>(clear oauth_tx, Cache-Control: no-store, Referrer-Policy: no-referrer)
```

---

## 6. HTTP API Contracts

### 6.1 Public OAuth Routes (`AuthController` — `/${API_PREFIX}/auth/oauth`)

| Method & Route | Auth | Throttle | Response / Behavior |
|---|---|---|---|
| `GET /auth/oauth/:provider/authorize` | `@Public()` | `authOAuthIp` | `@SkipResponseWrap()`. Validates `:provider` (`OAuthProvider`). If `GOOGLE_CLIENT_ID` is unset, redirects `302` to `${OAUTH_FRONTEND_REDIRECT_URL}#error=provider_unavailable` (with `Cache-Control: no-store`, `Referrer-Policy: no-referrer`). If Google discovery fails, redirects `302` with `#error=failed`. Otherwise stores Redis state (`mode: 'login'`), sets `oauth_tx` cookie, and redirects `302` to Google with `prompt=select_account`. |
| `GET /auth/oauth/:provider/callback` | `@Public()` | `authOAuthIp` | `@SkipResponseWrap()`. Sets `Referrer-Policy: no-referrer` and always clears `oauth_tx` cookie. Handles both `mode: 'login'` and `mode: 'link'`. If `error=access_denied` (or another Google error) arrives with a valid `state` and matching `oauth_tx` cookie, consumes the Redis state and redirects with `#error=access_denied` (or `#error=failed`). Never returns JSON on browser callback errors; always redirects `302` with an allowlisted error code. On `mode: 'login'` success, mints a 60 s single-use `handoffCode` + `oauth_handoff` cookie and redirects `302` to `${OAUTH_FRONTEND_REDIRECT_URL}#code=<handoffCode>`. On `mode: 'link'` success, links provider and redirects `302` to `${OAUTH_FRONTEND_LINK_REDIRECT_URL}#status=linked`. |
| `POST /auth/oauth/exchange` | `@Public()` | `authOAuthIp` | Origin-validated via `CookieCsrfGuard.setsAuthCookie`. Returns `404 RESOURCE_NOT_FOUND` if Google OAuth is not configured. Body: `OAuthExchangeDto` (`{ code: string }`). Requires matching `oauth_handoff` cookie + `userAgentHash`. Inside a user-locked PostgreSQL transaction (`lockUserSessions`), re-verifies `user.status === ACTIVE` and `user.emailVerifiedAt !== null`. Clears `oauth_handoff` cookie. Returns `200` with `SessionTokenResult` (`response.auth.login`) + refresh cookie, OR `LoginChallengeResult` (`response.auth.loginChallengeIssued`, no tokens/cookie) when `user.twoFactorEnabled === true` (with fail-closed `hasActiveCredential` check). |

#### Allowlisted Callback Redirect Error Codes
Every redirect error fragment (`#error=<code>`) emitted by `/authorize` or `/callback` MUST belong to this strict allowlist (never expose raw exception messages or stack traces):
- `access_denied` — user cancelled consent at Google
- `state_invalid` — missing/expired/replayed state or `oauth_tx` cookie mismatch
- `email_unverified` — Google returned `email_verified !== true`
- `email_missing` — Google ID token omitted `email`
- `account_link_required` — email belongs to an existing active user (or Google `sub` is already linked to another user during `mode: 'link'`)
- `account_unavailable` — user is deleted or missing verified status
- `account_suspended` — user account is suspended
- `provider_unavailable` — Google OAuth is disabled/unconfigured
- `failed` — upstream discovery/token-exchange error or unexpected failure

### 6.2 Authenticated Account Management Routes (`UsersController` — `/${API_PREFIX}/users/me/oauth`)

| Method & Route | Auth | Throttle | Request / Response & Ordering |
|---|---|---|---|
| `GET /users/me/oauth` | Bearer JWT | `authUserIp`, `authUserIdentifier` | `200` (`response.users.linkedAccountsRetrieved`). Returns `{ accounts: Array<{ provider: OAuthProvider; providerEmail: string | null; linkedAt: Date; lastLoginAt: Date | null }> }`. Never exposes `providerSubject`. |
| `POST /users/me/oauth/:provider/link/start` | Bearer JWT | `authSensitiveIp`, `authSensitiveIdentifier` | Origin-validated via `CookieCsrfGuard.setsAuthCookie` (sets `oauth_tx` cookie). Returns `404 RESOURCE_NOT_FOUND` if provider is unconfigured. Body: `OAuthReauthenticateDto` (`password`, plus `code` XOR `recoveryCode` when `twoFactorEnabled === true`). Ordering: (1) verify active verified user, (2) reject `409 AUTH_OAUTH_ALREADY_LINKED` if already linked, (3) verify password via Argon2 **before** DB lock, (4) if `twoFactorEnabled`, verify TOTP/recovery step-up inside `lockUserSessions` tx, (5) store Redis `link` state + set `oauth_tx` cookie, (6) return `200` (`response.users.oauthLinkInitiated`) with `{ authorizationUrl, expiresAt }`. |
| `DELETE /users/me/oauth/:provider` | Bearer JWT | `authSensitiveIp`, `authSensitiveIdentifier` | Body: `OAuthReauthenticateDto` (`password`, plus `code` XOR `recoveryCode` when `twoFactorEnabled === true`). **Exact Execution Order:** (1) verify active verified user & provider link exists (`404 RESOURCE_NOT_FOUND` if not linked), (2) pre-check **last-auth-method guard** (`hasPassword || linkedCount > 1`; if false → `409 AUTH_OAUTH_LAST_AUTH_METHOD` **before** password check so Google-only users receive `409` rather than a misleading `401`), (3) run Argon2 password verification **before** acquiring DB row lock, (4) open DB transaction with `lockUserSessions(userId, em)`, (5) re-check active verified user, provider link, and last-auth-method guard under lock, (6) if `twoFactorEnabled`, verify `code` XOR `recoveryCode` via `verifySecondFactorStepUp`, (7) delete `user_oauth_accounts` row, (8) revoke all **other** active sessions with `SessionRevokeReason.OAUTH_UNLINKED` while preserving `user.sessionId`, (9) post-commit: `sessionsService.writeRevocationState(revokedIds)` and enqueue `MailJobName.SEND_OAUTH_NOTICE` (`variant: 'unlinked'`), (10) return `200` (`response.users.oauthUnlinked`). |

### 6.3 Passwordless (OAuth-Only) User Support (Ships in Merged Stage 3+4)
1. **`GET /users/me` (`UserProfile`):** Add `hasPassword: boolean` (derived via `userCredentialRepo.existsForUser(userId)`), so clients know whether to show "Set Password" vs "Change Password" and whether unlinking Google is allowed.
2. **`POST /auth/password-reset/confirm` (`PasswordManagementService`):** Inside the existing user-locked transaction, if `credentials.findByUserIdForUpdate(token.userId, em)` returns `null` (an active, verified OAuth-only user), call `credentials.createCredential({ userId: token.userId, passwordHash: nextPassword.hash, pepperVersion: nextPassword.pepperVersion }, em)` instead of failing with `AUTH_RESET_TOKEN_INVALID`. All existing session revocation (`SessionRevokeReason.PASSWORD_RESET`) and token-consumption invariants remain unchanged.
3. **`POST /users/me/password`:** Deferred out of scope; password reset provides verified-email password initialization cleanly without adding a new auth surface.

---

## 7. Data Persistence, Redis Keys & Database Schema

### 7.1 PostgreSQL Schema & Migration

- **`user_oauth_accounts`:** Already created in `1769999999999-InitialAuthSchema.ts` with all required columns, `CHECK` constraints, `user_oauth_accounts_provider_subject_uq (provider, provider_subject)`, and `user_oauth_accounts_user_provider_uq (user_id, provider)`. No table changes needed.
- **New Migration (`1770000000005-AddOAuthUnlinkedSessionRevokeReason.ts`):**
  - Follows the exact pattern of `1770000000002` and `1770000000003`:
    - `PREVIOUS_REVOKE_REASONS`: `'logout', 'logout_all', 'password_change', 'password_reset', 'account_suspended', 'account_deleted', 'admin_revoked', 'reuse_detected', 'suspicious_activity', 'max_sessions_exceeded', 'email_changed', 'two_factor_disabled'`
    - `NEXT_REVOKE_REASONS`: `${PREVIOUS_REVOKE_REASONS}, 'oauth_unlinked'`
  - Updates `SessionRevokeReason.OAUTH_UNLINKED = 'oauth_unlinked'` in [session-revoke-reason.enum.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/modules/sessions/enums/session-revoke-reason.enum.ts).
  - Reversible `down()` restores the exact `1770000000003` check constraint list (including `'two_factor_disabled'`).

### 7.2 Repository Methods (`UserOAuthAccountRepository`)
- `findByProviderSubject(provider: OAuthProvider, providerSubject: string, em?: EntityManager)`
- `findByUserId(userId: string, em?: EntityManager)` (ordered by `createdAt ASC`)
- `findByUserAndProvider(userId: string, provider: OAuthProvider, em?: EntityManager)`
- `countForUser(userId: string, em?: EntityManager): Promise<number>`
- `touchLastLogin(id: string, providerEmail: string | null, em?: EntityManager): Promise<void>`
- `deleteByUserAndProvider(userId: string, provider: OAuthProvider, em?: EntityManager): Promise<boolean>`
- `deleteAllForUser(userId: string, em?: EntityManager): Promise<void>` (for soft-delete cleanup)

Also add `existsForUser(userId: string, em?: EntityManager): Promise<boolean>` to `UserCredentialRepository` for `hasPassword` and the last-auth-method guard.

### 7.3 Redis Keys & Purpose-Separated HMAC Digests

Add two enum values in [hashed-data.types.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/infrastructure/crypto/types/hashed-data.types.ts):
- `HashPurpose.OAUTH_STATE = 'oauth_state'`
- `HashPurpose.OAUTH_HANDOFF = 'oauth_handoff'`

| Logical Key (namespace `REDIS_PREFIXES.AUTH`) | Value Stored | TTL | Lua Atomicity |
|---|---|---|---|
| `{digest(state)}:oauth-state` | `{ provider, mode: 'login' \| 'link', userId?: string, codeVerifier, nonce, bindingHash, issuedAt }` | `OAUTH_STATE_TTL_SECONDS` (default `300`) | Claimed/released/consumed via `PENDING_STATE_SCRIPTS` |
| `{digest(state)}:oauth-claim` | `claimId` | 30 s lease (`claim-pending-state.lua`) | Shares `{digest(state)}` Redis Cluster hash tag |
| `{digest(handoffCode)}:oauth-handoff` | `{ userId, provider, bindingHash, uaHash, issuedAt }` | `OAUTH_HANDOFF_TTL_SECONDS` (default `60`) | Claimed/released/consumed via `PENDING_STATE_SCRIPTS` |
| `{digest(handoffCode)}:oauth-handoff-claim` | `claimId` | 30 s lease | Shares `{digest(handoffCode)}` Redis Cluster hash tag |

> [!NOTE]
> `codeVerifier` is stored as **plaintext** inside the short-lived (300 s), single-use Redis state payload (deleted on consume and bound to the `oauth_tx` browser cookie). It is never logged, never returned to clients, and never persisted in PostgreSQL.

---

## 8. Configuration, Environment Variables & Same-Site Deployment Constraint

Update [env.schema.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/config/env.schema.ts), `.env.example`, and `.env.test`:

| Variable | Validation / Default | Purpose |
|---|---|---|
| `GOOGLE_CLIENT_ID` | `z.string().optional()` | Existing (all-or-nothing with secret + callback URL) |
| `GOOGLE_CLIENT_SECRET` | `z.string().optional()` | Existing |
| `GOOGLE_CALLBACK_URL` | `z.url().optional()` + cross-field check: pathname must end with `/${API_PREFIX}/auth/oauth/google/callback`; must be `https:` in production | Fix `.env.example` & `.env.test` from `/api/v1/auth/google/callback` → `/api/v1/auth/oauth/google/callback` |
| `OAUTH_FRONTEND_REDIRECT_URL` | `z.url().optional()` (defaults to `${APP_URL}/auth/oauth/callback`; origin must belong to allowed origins `APP_URL` / `CORS_ORIGINS`) | Fixed destination for login callback `#code` / `#error` redirects |
| `OAUTH_FRONTEND_LINK_REDIRECT_URL` | `z.url().optional()` (defaults to `${APP_URL}/settings/security`; origin must belong to allowed origins `APP_URL` / `CORS_ORIGINS`) | Fixed destination for account-link `#status=linked` / `#error` redirects |
| `OAUTH_STATE_TTL_SECONDS` | `positiveInt(300)` | Lifetime of PKCE/state/nonce transaction in Redis |
| `OAUTH_HANDOFF_TTL_SECONDS` | `positiveInt(60)` | Lifetime of single-use post-callback exchange code |
| `OAUTH_DISCOVERY_TIMEOUT_MS` | `positiveInt(5000)` (max `10000`) | Timeout for Google OIDC discovery call (no retries) |
| `OAUTH_HTTP_TIMEOUT_MS` | `positiveInt(8000)` (max `10000`) | Timeout for Google token-endpoint exchange call (no retries) |
| `AUTH_OAUTH_IP_LIMIT` / `_TTL_SECONDS` | `positiveInt(20)` / `positiveInt(300)` | Named IP throttle bucket `authOAuthIp` on `/authorize`, `/callback`, `/exchange` |

> [!WARNING]
> **Same-Site Deployment Constraint:** Because `oauth_tx` (set via `fetch` on `POST /users/me/oauth/:provider/link/start`) and `oauth_handoff` (sent via `fetch` on `POST /auth/oauth/exchange`) use `SameSite=Lax`, the frontend SPA and this API **must be deployed same-site** (sharing the same registrable eTLD+1 domain, e.g., `app.example.com` and `api.example.com`, or same host/port locally), and frontend `fetch` calls to `link/start` and `exchange` **must** pass `credentials: 'include'`.

---

## 9. Security Threat Model & Invariants

| Threat | Mitigation in This Design |
|---|---|
| **Login CSRF** (attacker forces victim into attacker's Google account) | `oauth_tx` `HttpOnly` `SameSite=Lax` cookie stores random `browserBinding`; Redis state stores `SHA-256(browserBinding)`, verified via `timingSafeEqual` before code exchange. |
| **Stolen Access Token Backdoor Linking** | `POST /users/me/oauth/:provider/link/start` requires current password (+ TOTP/recovery step-up when `twoFactorEnabled = true`), preventing a stolen 10–15 min JWT from linking an attacker's Google account. |
| **Authorization Code Interception / Replay** | Mandatory PKCE (`S256`) + `nonce` + atomic single-use `PENDING_STATE_SCRIPTS.{claim, consume}` on Redis `state`. |
| **Open Redirect** | No client-supplied `redirectPath` parameter exists. Redirects target only server-configured `OAUTH_FRONTEND_REDIRECT_URL` / `OAUTH_FRONTEND_LINK_REDIRECT_URL` whose origins are validated against `APP_URL` / `CORS_ORIGINS`. |
| **Token & Code Leakage via URL / Referer / History** | Access and refresh tokens never appear in redirect URLs. Handoff code uses **fragment `#code=...` only** (never sent to servers in HTTP requests), callback responses set `Referrer-Policy: no-referrer` and `Cache-Control: no-store`, and the SPA immediately strips `#code` via `history.replaceState`. |
| **Pre-Account Takeover / Account Hijacking** | Reject `email_verified !== true` (`email_unverified`); never auto-link to any existing `users` row (active verified, active unverified, suspended, or deleted); never sync `users.email` from Google after initial creation. |
| **Account State Change During 60 s Handoff Window** | `POST /auth/oauth/exchange` re-checks `user.status === ACTIVE` and `user.emailVerifiedAt !== null` **inside the session DB transaction under `lockUserSessions`**. |
| **Bypassing App TOTP 2FA via Google** | If `user.twoFactorEnabled === true`, `POST /auth/oauth/exchange` checks `totpService.hasActiveCredential` (fail-closed `401` if missing) and issues a `LoginChallenge` without tokens or refresh cookie. |
| **Self-Lockout on Unlink** | `DELETE /users/me/oauth/:provider` checks `hasPassword || linkedCount > 1` **before** password verification (returning `409 AUTH_OAUTH_LAST_AUTH_METHOD` cleanly for Google-only users) and re-checks inside the user-locked transaction. |
| **Host Header Injection on Callback** | `currentUrl` passed to `oidc.authorizationCodeGrant` is built from configured `GOOGLE_CALLBACK_URL`, never from `request.headers.host`. |
| **Concurrent Callback / Exchange / Provisioning Races** | Atomic Lua claim/consume scripts + bounded timeouts (`5 s + 8 s < 30 s` lease, no retries) + PostgreSQL `23505` mapping on all 3 unique constraints. |
| **CSRF on Cookie-Setting Mutations** | `POST /auth/oauth/exchange` and `POST /users/me/oauth/:provider/link/start` are added to `CookieCsrfGuard.setsAuthCookie` (strict allowlisted `Origin` validation). Same-site deployment + `credentials: 'include'` required. |
| **Soft-Delete Orphaned OAuth Links** | `UsersService.deleteAccount` and `setStatus(DELETED)` delete `user_oauth_accounts` rows inside the soft-delete transaction. Re-login with the reserved deleted email redirects `#error=account_unavailable`. |
| **Secret & Query-String Leakage in Logs** | `AllExceptionFilter` strips query strings from logged/returned `path` (`request.url.split('?', 1)[0]`); `AppLogger` applies `redactString` to string context values and redacts `codeverifier`, `nonce`, `handoff`, `oauthcode`, and `?code=`/`state=`/`id_token=` query params. |

---

## 10. Error Codes, Cookies & Bilingual i18n Additions

### 10.1 Error Codes (`src/common/exceptions/error-code.enum.ts`)
- **Reuse existing:** `AUTH_OAUTH_STATE_INVALID`, `AUTH_OAUTH_FAILED`, `AUTH_OAUTH_EMAIL_UNVERIFIED`, `AUTH_OAUTH_EMAIL_MISSING`, `AUTH_ACCOUNT_SUSPENDED`, `AUTH_ORIGIN_REQUIRED`, `RESOURCE_NOT_FOUND`, `SERVICE_UNAVAILABLE`.
- **Add new:**
  - `AUTH_OAUTH_ACCOUNT_CONFLICT = 'AUTH_OAUTH_ACCOUNT_CONFLICT'` (`409`)
  - `AUTH_OAUTH_ALREADY_LINKED = 'AUTH_OAUTH_ALREADY_LINKED'` (`409`)
  - `AUTH_OAUTH_LAST_AUTH_METHOD = 'AUTH_OAUTH_LAST_AUTH_METHOD'` (`409`)

### 10.2 Cookies (`src/infrastructure/cookies/`)
Build cookie paths dynamically from `API_PREFIX` (`import { API_PREFIX } from '@common/constants/api.constants.js'`) — never hardcode `/api/v1`:
- `setOAuthTxCookie(reply, value)` / `clearOAuthTxCookie(reply)`:
  - Name: `__Secure-oauth_tx` when `secure`, else `oauth_tx`
  - Attributes: `httpOnly: true`, `secure: isProduction || cookieSecure`, `sameSite: 'lax'`, `path: /${API_PREFIX}/auth/oauth`, `maxAge: OAUTH_STATE_TTL_SECONDS`
- `setOAuthHandoffCookie(reply, value)` / `clearOAuthHandoffCookie(reply)`:
  - Name: `__Secure-oauth_handoff` when `secure`, else `oauth_handoff`
  - Attributes: `httpOnly: true`, `secure: isProduction || cookieSecure`, `sameSite: 'lax'`, `path: /${API_PREFIX}/auth/oauth/exchange`, `maxAge: OAUTH_HANDOFF_TTL_SECONDS`

### 10.3 Localization (`src/i18n/{en,ar}/`)
- `error.json`: `error.oauth.{stateInvalid, failed, emailUnverified, emailMissing, accountConflict, alreadyLinked, lastAuthMethod}`
- `response.json`: `response.users.{oauthLinkInitiated, oauthUnlinked}` (reusing existing `linkedAccountsRetrieved`, `auth.login`, `auth.loginChallengeIssued`)
- `mail.json`: `mail.OAUTH_NOTICE.{LINKED, UNLINKED}.{SUBJECT, TITLE, SUBTITLE, PARAGRAPH}`
- `validation.json`: `validation.provider.invalid`, `validation.handoffCode.invalid`

---

## 11. Staged Implementation Roadmap

Implement strictly stage-by-stage, stopping for verification and confirmation after each stage:

### Stage 1 — Foundation: `openid-client`, Config, Crypto, Cookies, Errors, i18n & Log Redaction
- Install `openid-client` v6 and verify ESM `nodenext` + `unplugin-swc` + Vitest + `oxlint --type-aware` compatibility.
- Fix `GOOGLE_CALLBACK_URL` in `.env.example` and `.env.test`; add OAuth env settings, origin checks, and `authOAuthIp` throttle bucket (`env.schema.ts`, `CustomThrottlerModule`).
- Add `HashPurpose.OAUTH_STATE` and `HashPurpose.OAUTH_HANDOFF`.
- Add `API_PREFIX`-based OAuth cookie helpers to `CookieService`.
- Add new `ErrorCode` values and bilingual `en`/`ar` i18n keys (`error.json`, `response.json`, `mail.json`, `validation.json`).
- Update `AppLogger` (apply `redactString` to string context values + redact `codeverifier`, `nonce`, `handoff`, `oauthcode`, and query params `code`/`state`/`id_token`) and strip query strings from `path` in `AllExceptionFilter`.
- **Tests:** `env.schema.spec.ts`, `cookie.service.spec.ts`, `logger.service.spec.ts`, `all-exception.filter.spec.ts`, i18n parity check.

### Stage 2 — `OAuthModule` Core, Mail Notices & Mock OIDC Provider Test Harness
- Create `OAuthModule` (`src/modules/oauth/`) **without** `OAuthAuthService`; relocate `UserOAuthAccountEntity` & `UserOAuthAccountRepository` into `src/modules/oauth/` (update imports, verify `data-source.ts` glob and migration parity).
- Implement `UserOAuthAccountRepository` domain queries, `UserCredentialRepository.existsForUser`, `GoogleOidcClientService` (lazy cached discovery, bounded timeouts without retries, mandatory `prompt: 'select_account'`, strict claim validation, no `avatarUrl` persistence), `OAuthStateService` (Redis `PENDING_STATE_SCRIPTS`), and `OAuthAccountService` (thin persistence primitives).
- Add `MailJobName.SEND_OAUTH_NOTICE` (`linked`, `unlinked`) to `MailModule` with bilingual templates.
- Build a local in-process mock OIDC provider helper (`test/helpers/mock-oidc-provider.ts`) serving `/.well-known/openid-configuration`, `/jwks`, and `/token` with RS256 signing for real `openid-client` cryptographic verification tests.
- **Tests:** Unit tests for `GoogleOidcClientService` (including real `openid-client` verification against the in-process mock OIDC server with `allowInsecureRequests` in test config only), `OAuthStateService`, `OAuthAccountService`, `UserOAuthAccountRepository`, `MailTemplatesService`/`MailProducer`, and Postgres repository integration test (`test/oauth-repositories.int-spec.ts`) + `npm run test:migrations`.

### Stage 3+4 (Merged, Single Deployable PR) — Public OAuth, User OAuth, Passwordless Support, Soft Delete & Unlink Migration
- Ship all user-facing OAuth & passwordless-account lifecycle changes atomically so passwordless users are never deployed in a broken state:
  - **Migration:** Add `SessionRevokeReason.OAUTH_UNLINKED` and `1770000000005-AddOAuthUnlinkedSessionRevokeReason.ts` (extending `1770000000003`'s list with both `'two_factor_disabled'` and `'oauth_unlinked'`, reversible `down()`).
  - **`AuthModule` (`OAuthAuthService` + `AuthController`):** Implement `GET /auth/oauth/:provider/authorize` (`@SkipResponseWrap()`), `GET /auth/oauth/:provider/callback` (`@SkipResponseWrap()`, `Referrer-Policy: no-referrer`, `#code` fragment only, `error=access_denied` state consumption, allowlisted error redirects), and `POST /auth/oauth/exchange` (Origin-validated via `CookieCsrfGuard`, re-checks `status=ACTIVE` and `emailVerifiedAt!=null` inside `lockUserSessions` tx, enforces TOTP 2FA / fail-closed when enabled, `404 RESOURCE_NOT_FOUND` when Google OAuth is unconfigured).
  - **Passwordless Support:** Expose `hasPassword: boolean` on `GET /users/me` (`UserProfile`), and update `PasswordManagementService.confirmPasswordReset` to insert an initial `user_credentials` row when an active verified user has none.
  - **`UsersModule` (`UserSecurityService` + `UsersController` + `UsersService`):**
    - `GET /users/me/oauth`
    - `POST /users/me/oauth/:provider/link/start` (`OAuthReauthenticateDto` password + TOTP/recovery step-up, Origin-checked via `CookieCsrfGuard`, `404` when unconfigured)
    - `DELETE /users/me/oauth/:provider` (`OAuthReauthenticateDto`; last-auth-method guard `409` checked **before** Argon2 password verification, Argon2 outside DB lock, re-check + step-up inside `lockUserSessions` tx, revoke other sessions with `SessionRevokeReason.OAUTH_UNLINKED`, preserve current session, post-commit `unlinked` notice)
    - Soft-delete cleanup in `UsersService.deleteAccount` & `setStatus(DELETED)` (`oauthAccountService.removeAllForUser(userId, em)`).
- **Tests:** Unit tests (`oauth-auth.service.spec.ts`, `user-security.service.spec.ts`, `users.service.spec.ts`, `users.controller.spec.ts`, `password-management.service.spec.ts`, `cookie-csrf.guard.spec.ts`, `auth.module.spec.ts`), migration round-trip test in `test/migrations.migration.int-spec.ts`, and full HTTP integration tests in `test/auth-http.int-spec.ts` (replacing the old `501` stubs).

### Stage 5 — Documentation & Full Verification Gate
- Update `docs/implementation/README.md` and `docs/auth-plan.md` to reflect implemented Google OAuth routes, `hasPassword`, passwordless reset credential creation, `SessionRevokeReason.OAUTH_UNLINKED`, and same-site deployment requirements.
- Run full verification gate:
  `npm run build && npm run lint && npm test && npm run check:deploy-config && npm run test:integration && npm run test:migrations`

---

## 12. Verification & Testing Strategy

### 12.1 Automated Test Matrix
1. **Real `openid-client` Cryptographic Verification (In-Process Mock OIDC Server, Stage 2):**
   - Local HTTP mock OIDC provider serving discovery metadata, JWKS (ephemeral RSA keypair), and `/token` endpoint (`allowInsecureRequests` enabled **in test config only**).
   - Verifies real `openid-client` v6 checks: valid RS256 ID token succeeds; bad signature, wrong `aud`, wrong `iss`, expired `exp`, mismatched `nonce`, mismatched `state`, missing `id_token`, `email_verified: false` (`AUTH_OAUTH_EMAIL_UNVERIFIED`), missing `email` (`AUTH_OAUTH_EMAIL_MISSING`), and oversized/malformed `sub` are all rejected.
   - Verifies discovery caching, concurrent discovery deduplication, timeout enforcement with zero retries, mandatory `prompt=select_account`, `code_challenge_method=S256`, and no Google tokens persisted or returned.
2. **State, Handoff & Logging Tests (Stages 1–2):**
   - Atomic Lua claim/release/consume, replay rejection, expired state/handoff, `oauth_tx`/`oauth_handoff` cookie mismatch (`AUTH_OAUTH_STATE_INVALID`), user-agent mismatch on exchange.
   - `AppLogger` & `AllExceptionFilter` tests proving `code`, `state`, `codeVerifier`, `nonce`, and `handoffCode` never appear in logs or error `path`.
3. **Public Auth HTTP Integration Tests (Stage 3+4 — Real PostgreSQL + Redis):**
   - Authorize returns `302` to Google with `prompt=select_account`, `Cache-Control: no-store`, sets `oauth_tx` cookie (`Path=/${API_PREFIX}/auth/oauth`), stores Redis state; when Google OAuth is disabled or discovery fails, redirects `302` with `#error=provider_unavailable` or `#error=failed`.
   - New Google user signup provisions `users` (`emailVerifiedAt` set, `avatarUrl: null`, no `user_credentials`) + `user_oauth_accounts`, redirects with `#code=<handoffCode>` (fragment only, `Referrer-Policy: no-referrer`), clears `oauth_tx`, sets `oauth_handoff`; `POST /auth/oauth/exchange` enforces `Origin`, issues session + refresh cookie, clears `oauth_handoff`, and `GET /users/me` reports `hasPassword: false`.
   - Passwordless user completes `POST /auth/password-reset/request` + `confirm` → creates initial `user_credentials` row, `GET /users/me` now reports `hasPassword: true`.
   - Returning Google user updates `last_login_at` and `user_oauth_accounts.provider_email` while leaving `users.email` untouched.
   - Returning Google user with `twoFactorEnabled = true` receives `LoginChallengeResult` (no tokens/cookie) from `POST /auth/oauth/exchange` and completes `/auth/login/verify` or `/auth/login/recovery`; missing TOTP credential fails closed (`401`).
   - Account suspended or deleted during the 60 s handoff window is rejected inside `POST /auth/oauth/exchange` transaction (re-check under `lockUserSessions`).
   - Existing `active` user (verified or unverified) email collision redirects `#error=account_link_required` (never auto-links or promotes); `suspended` → `#error=account_suspended`; `deleted` → `#error=account_unavailable`.
   - Callback with `error=access_denied` + valid `state` & matching `oauth_tx` cookie consumes Redis state and redirects `#error=access_denied`.
   - Concurrent callbacks on same `state`, concurrent `POST /auth/oauth/exchange` on same `handoffCode`, and `23505` races (`provider_subject_uq`, `users_email_uq`, `user_provider_uq`) behave deterministically.
   - Disabled provider (`GOOGLE_CLIENT_ID` unset) returns `404 RESOURCE_NOT_FOUND` on `POST /auth/oauth/exchange` and `POST /users/me/oauth/google/link/start`.
4. **User Linked-Accounts, Re-Auth Link, Unlink & Soft-Delete Integration Tests (Stage 3+4):**
   - `GET /users/me/oauth` returns linked providers without `providerSubject`.
   - `POST /users/me/oauth/google/link/start` rejects wrong password (`401`), missing/invalid TOTP when `twoFactorEnabled = true` (`400`/`429`), already-linked (`409 AUTH_OAUTH_ALREADY_LINKED`), and missing/foreign `Origin` (`403`); valid re-auth (+ step-up) returns `{ authorizationUrl }` + sets `oauth_tx`, callback links Google, enqueues `linked` notice, and rejects cross-user `sub` conflict (`#error=account_link_required`).
   - `DELETE /users/me/oauth/google`: Google-only user receives `409 AUTH_OAUTH_LAST_AUTH_METHOD` **before** password check (not `401`); user with password must provide valid password (+ TOTP/recovery step-up when 2FA enabled); deletes link, preserves current session, revokes other sessions with `SessionRevokeReason.OAUTH_UNLINKED` + Redis fence, and enqueues `unlinked` notice.
   - Soft-deleting a Google-linked user (`DELETE /users/me` / `setStatus(DELETED)`) deletes `user_oauth_accounts` rows inside the soft-delete transaction.
5. **Migration Integration Tests (`test/migrations.migration.int-spec.ts`):**
   - `1770000000005-AddOAuthUnlinkedSessionRevokeReason` `up()` accepts both `'two_factor_disabled'` and `'oauth_unlinked'`, `down()` restores the exact `1770000000003` check constraint, and schema parity stays empty after moving `UserOAuthAccountEntity`.

### 12.2 Manual End-to-End Verification Checklist (Google Cloud Console)
1. Configure an OAuth 2.0 Web Client in Google Cloud Console with Authorized Redirect URI `http://localhost:3000/api/v1/auth/oauth/google/callback`.
2. Populate `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_CALLBACK_URL` in `.env`.
3. Verify login, TOTP challenge handoff, authenticated linking, and unlinking in a browser; confirm DevTools shows `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `HttpOnly` `SameSite=Lax` cookies, `#code` fragment stripped via `history.replaceState`, and zero JWTs in URLs or logs.

---

## 13. Approved Architectural Decisions

1. **Email Collision / Account Linking (Option A):** Reject auto-linking on public OAuth login (`#error=account_link_required`); require existing users to authenticate with password (+ TOTP 2FA if enabled) and explicitly link Google via `POST /api/v1/users/me/oauth/:provider/link/start` (with password + TOTP/recovery re-authentication). `users.email` is never synced from Google after initial creation.
2. **Passwordless (OAuth-Only) Users:** Expose `hasPassword: boolean` on `GET /users/me` and allow `POST /auth/password-reset/confirm` to create an initial `user_credentials` row for active verified users without one (mandatory in merged Stage 3+4). Defer a dedicated `POST /users/me/password` endpoint.
3. **TOTP 2FA & Soft-Delete Behavior:** Enforce app TOTP/recovery verification after Google sign-in when `two_factor_enabled = true`; delete `user_oauth_accounts` rows inside the soft-delete transaction (`DELETE /users/me` and `setStatus(DELETED)`); reserved emails after soft delete match existing signup behavior and redirect with `#error=account_unavailable`.
4. **Unlink Session Revocation:** Introduce `SessionRevokeReason.OAUTH_UNLINKED` via migration `1770000000005-AddOAuthUnlinkedSessionRevokeReason.ts` (preserving `'two_factor_disabled'`), revoking all *other* active sessions while retaining the current session.
5. **Handoff & Disabled-Provider Semantics:** Use `#code=<handoffCode>` fragment handoff + `POST /api/v1/auth/oauth/exchange` with `Referrer-Policy: no-referrer`. When `GOOGLE_CLIENT_ID` is unset, API endpoints (`POST /auth/oauth/exchange`, `POST /users/me/oauth/:provider/link/start`) return **`404 RESOURCE_NOT_FOUND`**, and top-level browser `GET /auth/oauth/:provider/authorize` redirects `302` to `${OAUTH_FRONTEND_REDIRECT_URL}#error=provider_unavailable`.
