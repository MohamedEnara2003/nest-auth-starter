# Phase 1 — Dead Code, Constants, Types, and the API Error Contract

**Status:** Complete
**Depends on:** Phase 0
**Findings:** DEAD-01, CONST-01, TYP-01, API-02 (fail closed), API-03, API-04, API-05 (excluded), TEST-01 (TypeScript configuration half)
**Delivery:** Seven bounded steps, completed in order.

**Baseline note:** Build, lint, unit, and integration checks passed before implementation. The requested baseline `tsc` command initially failed because test files were included in the production config; the completed TEST-01 configuration split now makes the production typecheck pass.

## 1. Phase Objective

Remove code that no longer participates in any flow, give duplicated literals one owner, close the remaining fabricated-success endpoints, and make the error contract internally consistent.

After this phase:

- Deleting a file never changes behavior, because every deletion is proven unused.
- The refresh/signup cookie attributes, the API prefix, and the access-token TTL each have exactly one definition.
- `GET /users/me` no longer returns a hardcoded human name.
- A JWT failure produces an `errorCode` that exists in `ErrorCode`.
- `Retry-After` has one internal unit (milliseconds) and is never `0`.
- A locked login retains the generic Stage 7 `401` response without lock-state timing or headers.
- Test globals are no longer part of the production type surface.

## 2. Scope

### In scope

- Dead exports and one zero-byte file (full verified list in section 3, DEAD-01).
- `src/modules/auth/auth.service.ts`, `src/infrastructure/cookies/cookie.service.ts`, `cookie.constants.ts`, and `cookie.interface.ts` — signup cookie options and the single `SIGNUP_TOKEN_TTL_SECONDS`.
- `src/common/constants/api.constants.ts`, `src/main.ts`, and `src/common/utils/auth-no-store.hook.ts` — the shared API prefix.
- `src/infrastructure/throttler/storage/redis-throttler.storage.ts:3` — the `dist` type import.
- `src/modules/users/users.controller.ts` (11 handlers) and `src/modules/sessions/sessions.controller.ts` (`listSessions`).
- `src/infrastructure/jwt/custom-jwt.service.ts` — error typing.
- `src/common/exceptions/app.exception.ts`, `src/common/filters/all-exception.filter.ts` — retry metadata at the HTTP boundary.
- `tsconfig.json`, `tsconfig.spec.json`, Vitest configs, and `package.json`/`package-lock.json` for the unused sanitizer dependency.

### Out of scope

- Implementing users/sessions endpoints (deferred product work).
- Deleting `RolesGuard` and `Roles` — they are the basis of AUTHZ-01 in Phase 3, not dead code.
- Wiring `AppLogger.mailEvent` — Phase 4 (INF-05) decides whether to use it or remove it.
- Any change to revocation ordering or refresh rotation.

## 3. Identified Issues

### DEAD-01 — Dead exports and a zero-byte enum file

- **Severity:** Low
- **Location and proof:** each symbol below has exactly **one** occurrence in `src/` and `test/` — its own definition. Counts were taken with `Select-String -Pattern "\b<name>\b"` across all `.ts` files.

| Symbol | File | Recommendation |
|---|---|---|
| `maskIp` (whole file) | `src/common/utils/mask-ip.util.ts` (28 lines) | Delete file |
| `IpUtilService`, `IP_UTIL_SERVICE` | `src/common/utils/ip.util.ts:8,111` | Delete the class and token; keep `cleanIp` and `normalizeIp`, which are imported by `agent-info.helper.ts` and `geo.helper.ts` |
| `buildExpressTrustProxy` | `src/common/utils/trust-proxy.ts:48` | Delete the function; keep `cleanRawIp`, `isIpInCidr`, `isTrustedProxyIp` |
| `SUPPORTED_LANGUAGES` | `src/common/types/i18n.type.ts:6` | Delete the constant; `SupportedLanguage`, `DEFAULT_LANGUAGE`, `LANGUAGE_DIRECTION_MAP`, `getLanguageDirection` are live |
| `PaginatedResult<T>` | `src/common/types/response.model.ts:11` | Delete the interface; `Paginated<T>`, `PaginationMeta`, `ApiSuccessResponse` are live |
| `ERROR_I18N_KEYS`, `isErrorCode`, `TOKEN_ERROR_CODES` | `src/common/exceptions/error-catalog.ts` | Delete the file (all three exports unused) |
| `createLogger` | `src/common/logger/logger.service.ts:193` | Delete; it bypasses Nest DI and duplicates `LoggerModule` |
| `getRandomSixDigit` | `src/infrastructure/crypto/services/pepper.service.ts:27` | Delete; `OtpService.generateOtp` uses `randomInt(100000, 1000000)` directly |
| `unsafeDecode` | `src/infrastructure/jwt/custom-jwt.service.ts:116` | Delete; no caller, and it is a footgun for future authorization code |
| `cleanEmailHtml` | `src/infrastructure/mail/templates/utils/html-sanitizer.util.ts:25` | Delete together with the `sanitize-html` dependency; templates use `escapeHtml` only |
| `verifyLoginPassword` | `src/modules/auth/auth.service.ts:776` | Delete the one-line wrapper; `verifyDummyPassword` is called directly |
| `health-status.enum.ts` | `src/modules/health/enums/health-status.enum.ts` | Delete the 0-byte file; `HealthStatus` lives in `types/health.types.ts` |

- **Problem:** Dead exports enlarge the public surface a starter consumer can depend on, defeat "find usages" navigation, and hide which utilities are actually load-bearing.
- **Technical reasoning:** These are not stylistic preferences; each has zero references. The risk is asymmetric: keeping them costs maintenance and invites accidental use of a deliberately discouraged helper (`unsafeDecode`), while deleting them cannot break a compiled path.
- **Recommended solution:** Delete in one pull request, module by module, with `npm run build` after each module. Do not delete `RolesGuard`, `Roles`, `mailEvent`, `@CachePolicy`, or `CacheInterceptor` here — each has an assigned phase.

### CONST-01 — Cookie options, the API prefix, and signup TTL are duplicated literals

- **Severity:** Low
- **Location:** `AuthService.signupStart` sets the signup cookie with an inline option object and `SIGNUP_TOKEN_TTL_SECONDS` (`auth.service.ts:40,179-186`); `AuthService.signupComplete` clears it with a second inline object (`auth.service.ts:318-323`); `app.setGlobalPrefix('api/v1')` (`main.ts:74`); `isAuthResponse` regex `^\/api\/v1\/(?:auth|sessions)(?:\/|$)` (`auth-no-store.hook.ts:7`).
- **Problem:** The signup cookie's `__Host-` invariants (`Secure`, `Path=/`, no `Domain`, `HttpOnly`) are written twice by hand. The API prefix exists in bootstrap and in a regex. A future prefix change silently disables no-store on auth responses.
- **Technical reasoning:** `__Host-` cookies are rejected by browsers if `Secure` is missing, `Path` is not `/`, or `Domain` is present. Two hand-written copies are a guaranteed divergence point. The no-store hook is security-relevant: if it stops matching, auth responses become cacheable.
- **Recommended solution:** Add `API_PREFIX = 'api/v1'` (or `'/api/v1'`) to a shared constants module and use it in `setGlobalPrefix`, the no-store regex, and tests. Move the signup cookie into `CookieService`: `setSignupToken(reply, value)` and `clearSignupToken(reply)`, deriving `maxAge` from one exported `SIGNUP_TOKEN_TTL_SECONDS`. Keep the refresh cookie separate (Phase 0 already gave it one path constant).

### TYP-01 — Throttler storage imports a type from `dist`

- **Severity:** Low
- **Location:** `src/infrastructure/throttler/storage/redis-throttler.storage.ts:3` — `import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface.js';`
- **Problem:** The import reaches into the package's build output. It breaks if the package changes its output layout, and it bypasses the supported entry point.
- **Technical reasoning:** `@nestjs/throttler` does not re-export `ThrottlerStorageRecord` from its root (verified: root exports `throttler-storage.interface`, which exports `ThrottlerStorage`). The supported way to obtain the return shape is to derive it from `ThrottlerStorage`.
- **Recommended solution:**

```ts
import type { ThrottlerStorage } from '@nestjs/throttler';

type ThrottlerStorageRecord = Awaited<
  ReturnType<ThrottlerStorage['increment']>
>;
```

No runtime change; the method signature stays identical.

### API-02 — Users and sessions endpoints return fake identities and empty success bodies

- **Severity:** High (fail closed in this phase; feature implementation is deferred product work)
- **Location:** `src/modules/users/users.controller.ts` — `getProfile` returns `{ userName: "Mohamed Enara" }` at line 24; `updateProfile` (30), `requestEmailChange` (41), `resendEmailChange` (48), `confirmEmailChange` (55), `requestTwoFactorEnable` (62), `getLinkedAccounts` (76) return `{}`; `deleteAccount` (35), `confirmTwoFactorEnable` (67), `disableTwoFactor` (71), `unlinkAccount` (81) are `: void {}`. `src/modules/sessions/sessions.controller.ts` — `listSessions` returns `{}` at line 32.
- **Problem:** `GET /users/me` returns another person's name as the authenticated user's profile. Every mutation reports success while doing nothing, including account deletion and 2FA disable. `GET /sessions` returns an empty object instead of a list.
- **Technical reasoning:** The hardcoded name is worse than an unimplemented endpoint: a client will render it as the signed-in user. The `void` handlers return `204`/`200` with a success envelope, so a client cannot distinguish "deleted" from "ignored". This is the same fail-open class as API-01, and the same 501 mechanism applies.
- **Recommended solution:** In this phase, replace every body with `throw new NotImplementedException()` and remove success-only metadata. Keep `@ResponseMessage` off the 501 handlers. `GET /sessions` and `GET /users/me` stay authenticated (no `@Public()`), so unauthenticated callers still get `401` before `501`. Their actual product behavior is deferred and must be designed separately.

### API-03 — JWT verification errors escape the application error contract

- **Severity:** High
- **Location:** `CustomJwtService.verifyAccessToken` — `UnauthorizedException` at `custom-jwt.service.ts:74,87,97,99,103,110`; import at line 2.
- **Problem:** The service throws Nest's `UnauthorizedException`, whose response has no `code` field. `AllExceptionFilter.toErrorCode` therefore derives `"UNAUTHORIZED"` from the status key, which is **not** a member of `ErrorCode`. `AUTH_TOKEN_INVALID` and `AUTH_TOKEN_EXPIRED` exist but are never produced on this path.
- **Technical reasoning:** API clients branch on `errorCode`. A code outside the enum forces clients to special-case the auth boundary, and it defeats the existing `AUTH_TOKEN_EXPIRED` contract. The guard does not catch and translate either (`access-token.guard.ts`), so the leak reaches the wire.
- **Recommended solution:** Throw `AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID)` for malformed/unsigned/wrong-key/wrong-claim tokens and `AppException.unauthorized(ErrorCode.AUTH_TOKEN_EXPIRED)` for `TokenExpiredError`. Keep the messages non-specific. Update the 14 assertions in `custom-jwt.service.spec.ts` from `UnauthorizedException` to `AppException` and assert `code`. Optionally add a dedicated i18n key per code; reuse `error.unauthorized` for now.

### API-04 — Retry-After uses two internal units and can be dropped

- **Severity:** Medium
- **Location:** `AppErrorPayload.retryAfterMs` and `AppException` dual fields (`app.exception.ts:14,20-21,28,34,40`); `AppException.conflict(..., retryAfterMs?)` (86-90); `AppException.tooManyRequests(..., retryAfter?)` (96-99); filter header logic reads only `retryAfter` (`all-exception.filter.ts:93-98`) and i18n args (`116-118`); `OtpService.throwRateLimited` converts ms→s by hand (`otp.service.ts:120`).
- **Problem:** Two units coexist. `retryAfterMs` is serialized into the exception payload but the filter never reads it, so a conflict carrying `retryAfterMs` emits no `Retry-After` at all. `tooManyRequests` expects seconds, so every caller must remember to divide.
- **Technical reasoning:** The unit conversion belongs at the HTTP boundary, not in each caller. A dropped header is invisible in tests that only assert the status code, and a caller that forgets to divide emits a header 1000× too large.
- **Recommended solution:** Keep `retryAfterMs` as the only field. Compute `const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000))` once in `AllExceptionFilter`, use it for the header and for the `{ retryAfter: seconds }` i18n argument. Change `tooManyRequests` and `conflict` to accept milliseconds. `OtpService` passes `Math.max(pttlMs, 0)` without dividing. Update `all-exception.filter.spec.ts:92-104` (`retryAfterMs: 12_000` → header `'12'`) and `otp.service.spec.ts:88,103` (`retryAfterMs` 45_000 / 300_000).

### API-05 — Proposed lockout 429 conflicts with the Stage 7 contract (excluded)

- **Decision:** Excluded
- **Current status:** The generic `401` behavior is intentional.
- **Location:** `AuthService.login` — `const locked = await this.loginAttempts.isLocked(email)` (363), `if (locked.locked) { ... throw this.invalidLogin() }` (369-381), `AuthService.invalidLogin` returns `AppException.unauthorized(...)` (819).
- **Reason:** Stage 7 requires unknown account, wrong password, inactive/unverified user, and an active login lock to retain the same generic `401` response. A `429`, lock-specific header, message, or status difference would expose lock state. Route-level throttles may still return `429`.
- **Disposition:** Do not implement the earlier `429` proposal. Address lock-path timing equalization under AUTH-03 in Phase 0 without changing status, body, or headers.

### TEST-01 — Test globals are part of the production type surface (configuration half)

- **Severity:** Low
- **Location:** `tsconfig.json:28` — `"types": ["vitest/globals", "node"]`; `tsconfig.build.json:7` — `"exclude": ["node_modules", "test", "dist", "**/*spec.ts"]`; no `tsconfig.spec.json`.
- **Problem:** The single base config injects `describe`, `it`, `expect`, and `vi` into every source file's type space. Production code can call `vi.fn()` and still type-check. The build config excludes test files but cannot exclude their ambient types.
- **Technical reasoning:** Ambient test globals are the reason `src/**/*.spec.ts` needs no imports; that convenience leaks into the app. A separate spec config keeps the convenience for tests and removes it from `src/`.
- **Recommended solution:** Remove `vitest/globals` from `tsconfig.json`. Add `tsconfig.spec.json` extending the base with `"types": ["vitest/globals", "node"]` and `"include": ["src/**/*.spec.ts", "test/**/*.ts"]`. Point Vitest at it via `tsconfigPaths()` (it discovers `tsconfig.spec.json` when configured explicitly) and keep `tsconfig.build.json` as the build input. Repair the stale E2E route assertion as part of TEST-01.

## 4. Proposed Changes

1. [x] **DEAD-01:** delete the twelve items in the table, one module per commit. Keep `RolesGuard`, `mailEvent`, `@CachePolicy`, and `CacheInterceptor`.
2. [x] **CONST-01:** add `API_PREFIX` and `SIGNUP_TOKEN_TTL_SECONDS` to shared constants; add `CookieService.setSignupToken/clearSignupToken`; replace the literals in `main.ts`, the no-store hook, and `AuthService`.
3. [x] **TYP-01:** replace the `dist` import with the derived type.
4. [x] **API-02:** replace 12 handler bodies with `NotImplementedException`; add a contract test.
5. [x] **API-03:** translate JWT failures to `AppException` with `AUTH_TOKEN_INVALID` / `AUTH_TOKEN_EXPIRED`; update the spec.
6. [x] **API-04:** collapse to `retryAfterMs`; convert once in the filter; update the two specs.
7. [x] **TEST-01 (config half):** split `tsconfig.spec.json` from the base config and configure Vitest path resolution.

**API-05 disposition:** excluded; the generic login `401` and its headers remain unchanged.

## 5. Before & After Examples

### DEAD-01 — one representative deletion

Before (`src/modules/auth/auth.service.ts`):

```ts
private verifyLoginPassword(password: string): Promise<boolean> {
  return this.verifyDummyPassword(password);
}
```

After: the method is deleted; the existing call sites use `this.verifyDummyPassword(password)` directly.

### CONST-01 — signup cookie ownership

Before (`AuthService.signupStart` and `signupComplete`):

```ts
this.cookieService.set(reply, SIGNUP_TOKEN_COOKIE_NAME, signupToken, {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/',
  domain: undefined,
  maxAge: SIGNUP_TOKEN_TTL_SECONDS,
});

// elsewhere
this.cookieService.clear(reply, SIGNUP_TOKEN_COOKIE_NAME, {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/',
});
```

After (`CookieService`):

```ts
const SIGNUP_COOKIE_OPTIONS: CookieSerializeOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/', // required by the __Host- prefix
  // no domain: forbidden by __Host-
};

setSignupToken(res: FastifyReply, value: string): void {
  res.setCookie(SIGNUP_TOKEN_COOKIE_NAME, value, {
    ...SIGNUP_COOKIE_OPTIONS,
    maxAge: SIGNUP_TOKEN_TTL_SECONDS,
  });
}

clearSignupToken(res: FastifyReply): void {
  res.clearCookie(SIGNUP_TOKEN_COOKIE_NAME, SIGNUP_COOKIE_OPTIONS);
}
```

And the prefix:

```ts
// src/common/constants/api.constants.ts
export const API_PREFIX = 'api/v1';

// main.ts
app.setGlobalPrefix(API_PREFIX);

// auth-no-store.hook.ts
const isAuthResponse = new RegExp(
  `^/${API_PREFIX}/(?:auth|sessions)(?:/|$)`,
).test(path);
```

### TYP-01

Before:

```ts
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface.js';
```

After:

```ts
import type { ThrottlerStorage } from '@nestjs/throttler';

type ThrottlerStorageRecord = Awaited<
  ReturnType<ThrottlerStorage['increment']>
>;
```

### API-02

Before (`src/modules/users/users.controller.ts`):

```ts
@Get('me')
@ResponseMessage('response.users.profileRetrieved')
async getProfile() {
  return { userName: 'Mohamed Enara' };
}
```

After:

```ts
@Get('me')
getProfile(): never {
  throw new NotImplementedException();
}
```

### API-03

Before (`src/infrastructure/jwt/custom-jwt.service.ts`):

```ts
} catch (error) {
  if (error instanceof Error && error.name === 'TokenExpiredError') {
    throw new UnauthorizedException('Token expired');
  }
  throw new UnauthorizedException('Invalid token');
}
```

After:

```ts
} catch (error) {
  if (error instanceof Error && error.name === 'TokenExpiredError') {
    throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_EXPIRED);
  }
  throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
}
```

The `UnauthorizedException` import and every other `throw new UnauthorizedException('Invalid token')` in the method follow the same substitution.

### API-04

Before (`src/common/filters/all-exception.filter.ts`):

```ts
if (
  mappedException instanceof AppException &&
  mappedException.retryAfter !== undefined
) {
  response.header('Retry-After', String(mappedException.retryAfter));
}
```

After:

```ts
const retryAfterMs =
  mappedException instanceof AppException
    ? mappedException.retryAfterMs
    : undefined;
const retryAfterSeconds =
  retryAfterMs === undefined
    ? undefined
    : Math.max(1, Math.ceil(retryAfterMs / 1000));

if (retryAfterSeconds !== undefined) {
  response.header('Retry-After', String(retryAfterSeconds));
}
```

The i18n call uses `{ args: { retryAfter: retryAfterSeconds } }`.

### API-05 — preserve the generic lockout response

The locked branch must keep the same generic `401` response. Do not add a `Retry-After` header, lock-state field, or distinct message. Timing equalization is tracked separately as AUTH-03; it must not change this HTTP contract.

### TEST-01

Before (`tsconfig.json`):

```json
"types": ["vitest/globals", "node"]
```

After (`tsconfig.json`):

```json
"types": ["node"]
```

New `tsconfig.spec.json`:

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": { "types": ["vitest/globals", "node"] },
  "include": ["src/**/*.spec.ts", "test/**/*.ts"]
}
```

## 6. Dependencies

- **Phase 0** must be merged: the `501` mechanism, the refresh-cookie path constant, and `toAccessTokenResponse` are prerequisites for API-02 and CONST-01.
- API-03 and API-04 are independent; API-05 is excluded and has no implementation dependency.
- Phase 3 (AUTHZ-01) depends on API-03: the role claim must ride on a token whose failures are typed.
- Phase 4 (SVC-01) depends on the deletions and constants here to avoid re-creating dead code during the split.
- Deferred product work depends on API-02 being fail-closed so implementation is a visible change per endpoint.

## 7. Risk Assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Deleting an export that a consumer app imports | Low | Medium | The starter has no published package surface; still, list deletions in the release note. `rg` proof is included per symbol. |
| `cleanEmailHtml` removal also removes `sanitize-html` | Low | Low | No template calls it. Keep the dependency if user-supplied HTML is planned; drop it otherwise. |
| Moving signup cookies into `CookieService` changes `__Host-` behavior | Low | High | `__Host-` requires `Secure`, `Path=/`, no `Domain`. Assert all three in a unit test. |
| `API_PREFIX` regex change breaks no-store matching | Medium | Medium | Add a hook test that asserts `Cache-Control: no-store` on `/api/v1/auth/*` and `/api/v1/sessions/*`. |
| Changing the lockout response exposes lock state | High | Medium | Keep generic `401` with identical body and headers; separately test timing equalization. |
| `Retry-After` rounding changes client behavior | Low | Low | Clamp to a minimum of 1 second and assert both header and i18n argument. |
| Splitting `tsconfig` breaks editor or Vitest path resolution | Medium | Low | Verify `npm test`, `npm run build`, and IDE resolution; `vite-tsconfig-paths` supports an explicit `projects` option. |

## 8. Validation Checklist

### Automated

- [x] `npm run build`
- [x] `npm run lint` (passes with warnings)
- [x] `npm test`
- [x] `npm run test:integration`
- [x] `npx tsc -p tsconfig.json --noEmit`

### Dead code

- [x] Every deleted symbol returns zero `rg` matches.
- [x] `cleanIp`, `normalizeIp`, `isIpInCidr`, and `cleanRawIp` retain callers and compile; `isTrustedProxyIp` remains exported as specified.
- [x] `src/modules/health/enums/health-status.enum.ts` is gone and `HealthStatus` still resolves from `types/health.types.ts`.
- [x] `RolesGuard`, `Roles`, `mailEvent`, `@CachePolicy`, and `CacheInterceptor` are untouched.

### Constants

- [x] `rg "'/auth'" src/` and `rg "'api/v1'" src/` return no matches outside constants.
- [x] Signup cookie set and clear both produce `Secure`, `Path=/`, no `Domain`, `HttpOnly`.
- [x] No-store still applies to `/api/v1/auth/*` and `/api/v1/sessions/*`.

### API contract

- [x] Every users/sessions stub returns `501` with `errorCode: "NOT_IMPLEMENTED"`.
- [x] `GET /users/me` no longer contains a personal name.
- [x] An expired access token yields `AUTH_TOKEN_EXPIRED`; a malformed one yields `AUTH_TOKEN_INVALID`.
- [x] Emitted JWT error codes are members of `ErrorCode`.
- [x] `Retry-After` is present and ≥ 1 whenever `retryAfterMs` is set.
- [x] A locked login returns the same generic `401` body and headers as other credential failures.

### TypeScript configuration

- [x] `tsconfig.json` no longer lists `vitest/globals`.
- [x] `tsconfig.spec.json` exists and covers `src/**/*.spec.ts` + `test/**/*.ts`.
- [x] `src/` cannot reference `vi`, `describe`, or `it` without an import (verified with a temporary probe, then reverted).

## 9. Acceptance Criteria

- [x] All twelve dead-code items are removed with zero remaining references, and behavior is unchanged.
- [x] `API_PREFIX`, `SIGNUP_TOKEN_TTL_SECONDS`, and the signup cookie options each have exactly one definition.
- [x] No users or sessions handler returns `{}` or a hardcoded identity; unimplemented product routes return `501` until separately implemented.
- [x] JWT failures produce `AUTH_TOKEN_INVALID` / `AUTH_TOKEN_EXPIRED` through `AppException`.
- [x] `retryAfterMs` is the only retry field; the filter is the only place that divides by 1000; no `Retry-After: 0` is possible.
- [x] A locked login stays indistinguishable by status, body, and headers from other credential failures; route throttling remains the only login 429 path.
- [x] Production types no longer include Vitest globals; tests still run.
- [x] The full automated checklist passes, and Phase 0 tests still pass.
