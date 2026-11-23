# Phase 0 — Critical Hotfixes

**Status:** Complete
**Depends on:** Nothing (entry phase)
**Findings:** SEC-01, CFG-01, INF-01, API-01 (fail closed), AUTH-01, AUTH-02, AUTH-03, SVC-01 (minimal slice)
**Delivery:** Six bounded pull requests, in the order below.

## 1. Phase Objective

Stop the defects that currently break authentication, hide infrastructure failure, or report success for operations that were never performed. This phase does **not** implement product features, restructure modules, or split services. It makes the system honest and safe so later phases can refactor without masking live bugs.

Exit condition:

- A browser can obtain a refresh cookie and actually send it back to `POST /api/v1/auth/refresh`.
- Unimplemented endpoints return `501 Not Implemented`, never a fabricated `2xx`.
- Readiness reports Redis failure instead of `not_configured`.
- Proxy trust is derived from the same validated environment the rest of the application uses.
- Login prepares the dummy Argon2 hash before handling unknown identifiers and preserves Argon2 service failures.
- A locked login performs equivalent password-verification work while keeping the same generic response.
- Access-token responses use the single JWT TTL constant.

## 2. Scope

### In scope

- `src/infrastructure/cookies/cookie.service.ts` — `refreshCookieOptions`, plus the assertions in `src/infrastructure/cookies/cookie.service.spec.ts:46,54` and `test/auth-http.int-spec.ts:525,551,713`.
- `src/main.ts` — `resolveFastifyTrustProxy` and `bootstrap`; `src/config/env.schema.ts` — remove the implicit `TRUST_PROXY_HOPS` default in `EnvSchema.transform`.
- `src/modules/health/health.service.ts` (`checkRedis`, `readiness`) and `src/modules/health/health.controller.ts` (readiness gate).
- The eight stubbed handlers in `src/modules/auth/auth.controller.ts`.
- `src/modules/auth/auth.service.ts` — dummy hash initialization and error propagation during login verification.
- Focused `AuthService` tests for unknown-email verification and Argon2 queue failure.
- The three duplicated access-token response literals in `src/modules/auth/auth.service.ts` (lines 327, 515, 696 at review time).

### Out of scope

- Implementing password reset, change password, login challenge, or OAuth. These are deferred product work; their routes stay `501`.
- Splitting `AuthService`. Only the shared response helper is extracted here; the full split is Phase 4.
- Users/sessions controller stubs (API-02, Phase 1).
- Cookie `HttpOnly` defaults (SEC-02, Phase 2), API-prefix centralization (CONST-01, Phase 1), OTP lifecycle internals (owned by the dedicated OTP lifecycle document), JWT error typing (API-03, Phase 1).
- The dead `IpUtilService`, which is removed in Phase 1 (DEAD-01). It is the only consumer of `TRUST_PROXY_HOPS` outside `main.ts`.

## 3. Identified Issues

### SEC-01 — Refresh cookie is scoped to a path the API never serves

- **Severity:** Critical
- **Location:** `CookieService.refreshCookieOptions` in `src/infrastructure/cookies/cookie.service.ts` (`path: '/auth'` at line 91); global prefix `app.setGlobalPrefix('api/v1')` at `src/main.ts:74`; auth controller base route `@Controller('auth')`; tests at `cookie.service.spec.ts:46,54` and `auth-http.int-spec.ts:525,551,713`.
- **Problem:** The refresh cookie is written with `Path=/auth`, but refresh is `POST /api/v1/auth/refresh` and logout is `POST /api/v1/auth/logout`. A browser only sends a cookie when the request path starts with the cookie's `Path`. `/api/v1/auth/refresh` does not start with `/auth`, so the cookie is never sent. Refresh always fails with `AUTH_REFRESH_INVALID`.
- **Technical reasoning:** `setRefreshToken` and `clearRefreshToken` both delegate to `refreshCookieOptions`, so the wrong path is applied consistently. The signup cookie uses `Path=/` (`auth.service.ts` `signupStart`), which is why signup completion works and refresh does not. Unit tests assert the configured string instead of simulating path matching, and the integration test codifies the wrong value at three call sites. `Path=/auth` would only work if the API had no prefix.
- **Recommended solution:** Introduce `REFRESH_COOKIE_PATH = '/'` next to the existing cookie constants and use it in `refreshCookieOptions` for both set and clear. Add an integration test that signs up, extracts the refresh cookie, and successfully calls `/api/v1/auth/refresh`. Update all five assertions.

### CFG-01 — Proxy trust is resolved from raw env with a conflicting default

- **Severity:** Critical
- **Location:** `resolveFastifyTrustProxy` (`src/main.ts:21-40`, raw reads at 22 and 29); `TRUST_PROXY_HOPS` optional at `env.schema.ts:193` and defaulted to `1` in `EnvSchema.transform` (`env.schema.ts:504`); IP tracker `custom-throttler.module.ts:17-18`; IP-keyed auth throttles `custom-throttler.module.ts:62-98`.
- **Problem:** Bootstrap resolves `trustProxy` from `process.env` before Zod runs. The schema separately defaults `TRUST_PROXY_HOPS` to `1`, but that value never reaches Fastify. In production, an operator who omits both variables gets "trust one hop" from the schema and `false` from Fastify.
- **Technical reasoning:** Fastify's `trustProxy` decides whether `request.ip` is the socket address or the forwarded chain; `ipTracker` and every `AUTH_*_IP_*` throttler use that value. Behind a load balancer with `trustProxy: false`, every client shares the proxy IP: IP throttles become global, and lockouts affect all users. With no proxy and `trustProxy` enabled, a client can spoof `X-Forwarded-For` and evade IP throttles. `TRUST_PROXY_CIDRS` is also accepted without CIDR validation.
- **Recommended solution:** Validate once at the top of `bootstrap()` (`const env = validateEnv(process.env)`) and pass the typed value into `resolveFastifyTrustProxy(env)`. Remove `TRUST_PROXY_HOPS: data.TRUST_PROXY_HOPS ?? 1`. In production, require an explicit choice and log a startup warning when neither variable is set; validate CIDRs with the existing `isIpInCidr` helper (or `ip-address`). The dead `IpUtilService` (`getEnv(config, 'TRUST_PROXY_HOPS')`) must not be resurrected without handling `undefined`.

### INF-01 — Redis readiness check always reports `not_configured`

- **Severity:** Critical
- **Location:** `HealthService.checkRedis` (`src/modules/health/health.service.ts:73-83`); status aggregation `readiness` (`health.service.ts:37-49`); controller gate `src/modules/health/health.controller.ts:29-34`; Redis export `src/infrastructure/redis/redis.module.ts:22`.
- **Problem:** `checkRedis()` returns `'not_configured'` when `REDIS_URL` is absent and then returns `'not_configured'` again inside the `try` block. It never pings Redis. Readiness reports `ok` while Redis is down, and the controller returns `503` only when the database is down.
- **Technical reasoning:** `readiness()` computes `database === 'up' && redis !== 'down'`; because Redis can never be `'down'`, the Redis branch is dead. Authentication cannot work without Redis (`CacheService`, `AuthStateService`, throttler), so a load balancer keeps routing traffic to an instance that cannot authenticate anyone. The existing `withTimeout` helper is already suitable for a bounded ping.
- **Recommended solution:** Inject `REDIS_CLIENT`, run `await withTimeout(this.redis.ping())`, and return `'up'` only for `PONG`, `'down'` on error/timeout, `'not_configured'` only outside production when `REDIS_URL` is unset. Make the controller return `503` when **either** dependency is `down`.

### API-01 — Auth endpoints fail open with fabricated 2xx responses

- **Severity:** Critical
- **Location:** `src/modules/auth/auth.controller.ts` — `verifyLogin` (return `{}` at 60), `resendLogin` (69), `requestPasswordReset` (145), `validatePasswordReset` (153), `confirmPasswordReset` (`: void {}` at 159), `changePassword` (165), `authorizeOAuth` (`: void {}` at 172), `completeOAuth` (178).
- **Problem:** Each handler returns `{}` or `void` while carrying `2xx` `@HttpCode` metadata and a success `@ResponseMessage`. `ResponseInterceptor` wraps the empty object in a success envelope. Clients see "password reset requested" or a redirect status with no `Location`, although nothing happened. `password-reset/confirm` and `change-password` can report success without changing a password.
- **Technical reasoning:** This is fail-open API behavior. It prevents integration tests from distinguishing implemented from unimplemented endpoints and trains clients to ignore the body. It is worse than `404` because it is a deliberate success signal. The filter already supports 501: `ERROR_KEY_BY_STATUS[HttpStatus.NOT_IMPLEMENTED] = 'notImplemented'` (`all-exception.filter.ts:34`), and both locales define `error.notImplemented`.
- **Recommended solution:** Replace each body with `throw new NotImplementedException()` from `@nestjs/common`. Remove `@HttpCode` and `@ResponseMessage` from handlers that can no longer succeed. Keep `@Public()` and the DTO so malformed input still returns `400` before the `501`. Do not add a new `ErrorCode`; the filter derives `NOT_IMPLEMENTED` from the status key. Add a contract test over all eight routes.

### AUTH-01 — Dummy hash generation is lazy

- **Severity:** High
- **Location:** `AuthService.verifyDummyPassword` and the module-scoped `dummyHashPromise` in `src/modules/auth/auth.service.ts`.
- **Problem:** The first unknown-identifier login generates a dummy Argon2 hash and then verifies it. A known-user login only verifies its stored hash. This creates a first-request timing difference despite the cached dummy hash.
- **Recommended solution:** Prepare the dummy hash during application initialization using the configured Argon2 implementation and parameters. Do not generate it on the request path. Keep the unknown-user path performing one verification and retain the same generic 401.

### AUTH-02 — Dummy verification hides Argon2 service failures

- **Severity:** Medium
- **Location:** `AuthService.verifyDummyPassword` in `src/modules/auth/auth.service.ts`.
- **Problem:** The method catches every verification error, clears the cache, and returns `false`. A queue timeout or unavailable Argon2 capacity is therefore converted to a credential failure on the unknown-user path, while a known-user path can return service unavailable.
- **Recommended solution:** Rebuild/reset a failed dummy-hash initialization when appropriate, but do not suppress verification infrastructure errors. Preserve generic 401 only for completed invalid credential checks; let operational failures retain the application's service-unavailable behavior.

### AUTH-03 — Login lock branch is faster than credential failure

- **Severity:** Medium
- **Location:** `AuthService.login` lock check before the password-verification path in `src/modules/auth/auth.service.ts`.
- **Problem:** An active lock returns before Argon2 verification, making the generic `401` response measurably faster than a wrong-password response and exposing lock state through timing.
- **Recommended solution:** When the identifier is locked, run one verification against the already-prepared dummy hash before returning the same generic `401`. Do not add a lock-specific body, status, header, or timing value. Route-level throttling remains separately allowed to return `429`; test that lock-state output is identical and the locked path invokes verification.

### SVC-01 — `AuthService` is a 17-dependency God service with duplicated token TTLs (minimal slice)

- **Severity:** High (full decomposition in Phase 4)
- **Location:** `AuthService` constructor (`src/modules/auth/auth.service.ts:69-89`), 864 lines; response literals at 327, 515, 696; canonical constant `JWT_ACCESS_TTL_SECONDS` in `src/infrastructure/jwt/jwt.constants.ts:2`.
- **Problem:** Signup, login, refresh, logout, session creation, geo/device logging, and unused password-reset/OAuth repositories all live in one class. The access-token response shape is duplicated three times with a literal `600` instead of `JWT_ACCESS_TTL_SECONDS`, which is the value actually used to sign the token (`jwt.config.ts:27`, `custom-jwt.service.ts:57,107`).
- **Technical reasoning:** A hardcoded `expiresInSeconds` is a protocol lie: `exp` comes from the signing configuration while the response comes from a literal. Today they agree, so there is no live bug, but any TTL change silently desynchronizes clients. The 17 dependencies (two of them never used) also make every test construct a large mock surface.
- **Recommended solution (this phase only):** Add a private `toAccessTokenResponse(accessToken)` returning `{ accessToken: accessToken.token, expiresAt: accessToken.expiresAt, expiresInSeconds: JWT_ACCESS_TTL_SECONDS }` and use it at all three return sites. Add a unit test asserting the constant. Do not move methods or touch transaction/compensation logic here; Phase 4 performs the split.

## 4. Proposed Changes

1. [x] **SEC-01 — cookie path.** Add `REFRESH_COOKIE_PATH` to `cookie.constants.ts`; use it in `refreshCookieOptions`; update `cookie.service.spec.ts:46,54` and `auth-http.int-spec.ts:525,551,713`; add a refresh round-trip test.
2. [x] **API-01 — fail closed.** Import `NotImplementedException`; replace the eight bodies; remove misleading success metadata; add the 501 contract test.
3. [x] **INF-01 — readiness.** Inject `REDIS_CLIENT`; implement `ping()` with `withTimeout`; fail readiness on Redis down.
4. [x] **CFG-01 — proxy trust.** Validate env in `bootstrap()`; resolve trust from the typed snapshot; drop the schema default; validate CIDRs; warn in production when unset.
5. [x] **AUTH-01/AUTH-02/AUTH-03 — login verification.** Build the dummy hash before serving requests; verify unknown identifiers and locked attempts once; preserve Argon2 queue/unavailability errors and generic 401 lockouts.
6. [x] **SVC-01 minimal.** Add `toAccessTokenResponse`; replace the three literals; add the TTL invariant test.

Implementation note: the user-approved dependent adjustment in `src/common/utils/ip.util.ts` treats an absent `TRUST_PROXY_HOPS` value as `0`, allowing the schema default removal to build without reintroducing implicit proxy trust.

No other file may change in this phase. In particular, do not "clean up" the stubs' DTOs, guards, or messages.

## 5. Before & After Examples

### SEC-01 — refresh-cookie path

Before (`src/infrastructure/cookies/cookie.service.ts`, `refreshCookieOptions`):

```ts
private refreshCookieOptions(maxAge?: number): CookieSerializeOptions {
  const options: CookieSerializeOptions = {
    httpOnly: true,
    secure:
      this.configService.get<string>('NODE_ENV') === 'production' ||
      this.configService.get<boolean>('COOKIE_SECURE', true),
    sameSite: this.configService.get<'lax' | 'strict' | 'none'>(
      'COOKIE_SAME_SITE',
      'lax',
    ),
    path: '/auth',
  };
  // ...
}
```

After:

```ts
// Set and clear must use the same path. '/' also survives an API-prefix change.
const REFRESH_COOKIE_PATH = '/';

private refreshCookieOptions(maxAge?: number): CookieSerializeOptions {
  const options: CookieSerializeOptions = {
    httpOnly: true,
    secure:
      this.configService.get<string>('NODE_ENV') === 'production' ||
      this.configService.get<boolean>('COOKIE_SECURE', true),
    sameSite: this.configService.get<'lax' | 'strict' | 'none'>(
      'COOKIE_SAME_SITE',
      'lax',
    ),
    path: REFRESH_COOKIE_PATH,
  };
  // ...
}
```

### API-01 — fail closed

Before:

```ts
@Post('password-reset/confirm')
@Public()
@HttpCode(HttpStatus.NO_CONTENT)
confirmPasswordReset(@Body() _dto: ConfirmPasswordResetDto): void {}

@Post('change-password')
@HttpCode(HttpStatus.OK)
@ResponseMessage('response.auth.passwordChanged')
changePassword(@Body() _dto: ChangePasswordDto) {
  return {};
}
```

After:

```ts
import { NotImplementedException } from '@nestjs/common';

@Post('password-reset/confirm')
@Public()
confirmPasswordReset(@Body() _dto: ConfirmPasswordResetDto): never {
  throw new NotImplementedException();
}

@Post('change-password')
changePassword(@Body() _dto: ChangePasswordDto): never {
  throw new NotImplementedException();
}
```

The DTO decorators still run: an invalid body returns `400`, a valid body returns `501`.

### INF-01 — readiness ping

Before (`HealthService.checkRedis`):

```ts
private async checkRedis(): Promise<DependencyStatus> {
  if (!this.config.get<string>('REDIS_URL')) return 'not_configured';
  try {
    return 'not_configured';
  } catch (error) {
    this.logger.warn('Readiness: redis unavailable', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return 'down';
  }
}
```

After:

```ts
private async checkRedis(): Promise<DependencyStatus> {
  if (!this.config.get<string>('REDIS_URL')) {
    return this.config.get<string>('NODE_ENV') === 'production'
      ? 'down'
      : 'not_configured';
  }
  try {
    const pong = await withTimeout(this.redis.ping());
    return pong === 'PONG' ? 'up' : 'down';
  } catch (error) {
    this.logger.warn('Readiness: redis unavailable', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return 'down';
  }
}
```

Constructor gains `@Inject(REDIS_CLIENT) private readonly redis: Redis` (`Redis` as a type-only import from `ioredis`). Controller gate:

```ts
if (
  result.checks.database === 'down' ||
  result.checks.redis === 'down'
) {
  throw AppException.serviceUnavailable(ErrorCode.SERVICE_UNAVAILABLE);
}
```

### CFG-01 — validated proxy trust

Before (`src/main.ts:21-40`):

```ts
function resolveFastifyTrustProxy(): FastifyServerOptions['trustProxy'] {
  const cidrs = process.env.TRUST_PROXY_CIDRS?.split(',') /* ... */;
  if (cidrs && cidrs.length > 0) return cidrs;
  const hops = Number(process.env.TRUST_PROXY_HOPS);
  if (Number.isInteger(hops) && hops > 0) return (_a, hop) => hop < hops;
  if (process.env.NODE_ENV !== 'production') return ['127.0.0.1/32', '::1/128'];
  return false;
}
```

After:

```ts
import { validateEnv, type EnvConfig } from './config/env.schema.js';

function resolveFastifyTrustProxy(
  env: EnvConfig,
): FastifyServerOptions['trustProxy'] {
  if (env.TRUST_PROXY_CIDRS) {
    return env.TRUST_PROXY_CIDRS.split(',')
      .map((cidr) => cidr.trim())
      .filter(Boolean);
  }
  if (env.TRUST_PROXY_HOPS !== undefined) {
    return (_address: string, hop: number): boolean =>
      hop < env.TRUST_PROXY_HOPS!;
  }
  return env.NODE_ENV === 'production' ? false : ['127.0.0.1/32', '::1/128'];
}

async function bootstrap(): Promise<void> {
  const env = validateEnv(process.env);
  const fastifyAdapter = new FastifyAdapter({
    trustProxy: resolveFastifyTrustProxy(env),
    bodyLimit: 100 * 1024,
    requestTimeout: 30_000,
    keepAliveTimeout: 65_000,
  });
  // ...
}
```

And in `EnvSchema.transform`, delete `TRUST_PROXY_HOPS: data.TRUST_PROXY_HOPS ?? 1`.

### SVC-01 minimal — one access-token response

Before (three sites):

```ts
return {
  accessToken: result.accessToken.token,
  expiresAt: result.accessToken.expiresAt,
  expiresInSeconds: 600,
};
```

After:

```ts
import { JWT_ACCESS_TTL_SECONDS } from '@infrastructure/jwt/jwt.constants.js';

private toAccessTokenResponse(accessToken: {
  token: string;
  expiresAt: Date;
}): { accessToken: string; expiresAt: Date; expiresInSeconds: number } {
  return {
    accessToken: accessToken.token,
    expiresAt: accessToken.expiresAt,
    expiresInSeconds: JWT_ACCESS_TTL_SECONDS,
  };
}

// At each call site:
return this.toAccessTokenResponse(result.accessToken);
```

## 6. Dependencies

- **No prerequisite phase.**
- `validateEnv` is already exported from `src/config/env.schema.ts`; no new dependency is required.
- `REDIS_CLIENT` is exported by `RedisModule` (`redis.module.ts:22`), which is `@Global`; `HealthModule` can inject it. Adding `RedisModule` to `HealthModule.imports` is optional for explicitness.
- Phase 1 consumes the fail-closed pattern and `toAccessTokenResponse`.
- Phase 2 consumes the validated bootstrap snapshot introduced here.
- Phase 4 performs the full `AuthService` split.
- Product implementations for the routes made `501` are intentionally outside this roadmap.
- `docs/auth-plan.md` remains the reference for revocation ordering; this phase does not change it.

## 7. Risk Assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Broadening the refresh cookie to `Path=/` sends it to more endpoints | Medium | Low | The cookie is `HttpOnly` and `Secure` in production; `CookieCsrfGuard` requires an allowed `Origin` for cookie-authenticated unsafe methods. Use `/api/v1/auth` later if strict scoping is required, but only after CONST-01 centralizes the prefix. |
| Returning `501` breaks clients that treated the stubs as success | High | Medium | Intentional. Announce the contract change; add the 501 test; clients must handle `success: false`. |
| Readiness now returns `503` during a Redis outage and the orchestrator removes all instances | Medium | High | That is correct: the instance cannot authenticate. Ensure Redis has a restart policy and monitoring, and keep the ping bounded at 2 s. |
| Requiring explicit proxy trust breaks an existing deployment | Medium | Medium | Do not fail startup; default to `false` and emit a prominent production warning. Add the variable to the deployment checklist and `.env.example`. |
| `validateEnv(process.env)` runs twice (bootstrap and `ConfigModule`) | Low | Low | Both are pure and the env file is already loaded. Phase 2 can cache the snapshot. |
| The TTL helper changes an error path | Low | Low | The helper is pure; add the invariant test and run the login/signup/refresh specs. |

## 8. Validation Checklist

### Automated

- [x] `npm run build`
- [x] `npm run lint` (passes with existing warnings)
- [x] `npm test`
- [x] `npm run check:deploy-config`
- [x] `npm run test:integration`
- [ ] `npm run test:e2e` (not run; the known TEST-01 root-route mismatch remains outside this phase)

### Cookie path

- [x] `cookie.service.spec.ts:46,54` assert `Path=/` for set and clear.
- [x] `auth-http.int-spec.ts:525,551,713` assert `Path=/`.
- [x] A signup response's refresh cookie is accepted by `POST /api/v1/auth/refresh`.
- [x] `clearRefreshToken` uses the same path as `setRefreshToken`.

### Fail-closed endpoints

- [x] All eight handlers return `501`.
- [x] Body is `success: false`, `errorCode: "NOT_IMPLEMENTED"`, localized `notImplemented` message.
- [x] Invalid DTO input still returns `400` before the `501`.
- [x] No stub returns `{}`, `void`, or a fabricated identity.

### Readiness

- [x] Redis running → `redis: "up"` and `200`.
- [x] Redis stopped → `503` and `redis: "down"`.
- [x] Database stopped → `503`.
- [x] The ping is bounded by `CHECK_TIMEOUT_MS` (2 s).

### Login verification

- [x] Dummy hash initialization completes before the first login request is handled.
- [x] An unknown identifier invokes one password verification and returns the same generic `401` body as a wrong password.
- [x] Argon2 queue/service failures are not converted into `401`.
- [x] Login lockout remains the generic `401`; it does not expose a distinct status, lock duration, or `Retry-After`.
- [x] An active login lock invokes one dummy-hash verification before returning the same generic `401`.

### Proxy trust

- [x] `rg "process\.env\.TRUST_PROXY" src/` returns no matches.
- [x] `TRUST_PROXY_HOPS` has no implicit production default in `EnvSchema.transform`.
- [x] Invalid CIDRs are rejected or logged before requests are served.
- [x] A production start without either variable logs a clear warning.

### Access-token TTL

- [x] `rg "expiresInSeconds: 600" src/` returns no matches.
- [x] `expiresInSeconds` equals `JWT_ACCESS_TTL_SECONDS` for signup, login, and refresh.

## 9. Acceptance Criteria

- [x] A browser-like request completes signup, receives the refresh cookie, and successfully refreshes with it.
- [x] All eight auth stubs return `501` with the standard error envelope; none returns a success payload.
- [x] Readiness reports `redis: "down"` and HTTP `503` when Redis is unavailable, and `redis: "up"` when it is available.
- [x] Proxy trust is resolved from the validated environment; production has no implicit hop default; the resolved mode is logged.
- [x] The three access-token response sites use `JWT_ACCESS_TTL_SECONDS`; no literal `600` remains in `auth.service.ts`.
- [x] The first unknown-identifier request does not perform an extra Argon2 hash, and operational verification errors retain their service error.
- [x] Login lockout remains indistinguishable by status/body/headers from other credential failures.
- [x] The active-lock path performs verification work and does not expose lock state through a shorter response path.
- [x] The automated checklist passes, with the unrun TEST-01 E2E check recorded above.
- [x] No unrelated source file was modified; the single approved `ip.util.ts` dependent fix is recorded above.
- [ ] A release note documents the `501` contract change, the cookie path fix, and the readiness behavior change (not created in this implementation scope).
