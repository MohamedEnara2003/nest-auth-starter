# Phase 2 — Configuration, Bootstrap, and Cookie Security

**Status:** Complete
**Depends on:** Phase 0 (validated bootstrap snapshot), Phase 1 (constants and error contract)
**Findings:** CFG-02, CFG-03, SEC-02
**Delivery:** Three bounded steps, completed in the documented safe order.

## 1. Phase Objective

Make the validated environment the only authority for runtime configuration, delete settings that promise behavior the code does not implement, and make cookie security unconditional.

After this phase:

- Every variable declared in `EnvSchema` is read by code, and every variable read by code is declared in `EnvSchema` (with two documented, deliberate exceptions: process-level `UV_THREADPOOL_SIZE` and `NODE_ENV`).
- No runtime module reads `process.env` directly for application settings.
- `QUEUE_WORKERS_ENABLED=false` actually disables workers.
- Cookies are `HttpOnly` in every environment, including development and test.
- `.env.example` and the schema agree.

## 2. Scope

### In scope

- `src/config/env.schema.ts` — remove dead keys, add the undeclared keys, replace the `UV_THREADPOOL_SIZE` refinement with a startup warning contract.
- `src/config/configuration.ts` — add typed accessors (`getEnvBoolean` or equivalent) if needed.
- `src/config/config.module.ts`, `src/config/load-env.ts`, and `src/infrastructure/database/data-source.ts` — centralize the remaining raw environment access and capture the process-start threadpool setting before dotenv loading.
- `src/common/logger/logger.module.ts` and `src/common/logger/logger.service.ts` — constructor options and `ConfigService` injection for level/file path.
- `src/common/helpers/geo.helper.ts` and `src/common/decorators/geo.decorator.ts` — one configuration snapshot instead of raw reads.
- `src/infrastructure/throttler/custom-throttler.module.ts` — declared throttle knobs.
- `src/infrastructure/queue/base/base.processor.ts:44` — boolean-safe workers switch.
- `src/infrastructure/cookies/cookie.service.ts:27` — `httpOnly: true`.
- `src/main.ts` — `UV_THREADPOOL_SIZE` startup warning.
- `.env.example` — align with the final schema (documentation change; do not edit during this documentation task).

### Out of scope

- Logger redaction, stream lifecycle, and `setContext` semantics — Phase 4 (INF-05). This phase only changes where the logger gets its values.
- Cookie path and `SameSite` deployment decision — Phase 0 (path) and a documented product decision (`SameSite`).
- Redis Cluster support and cluster-specific throttler key hashing are excluded; the application uses standalone ioredis.
- OTP lifecycle internals — owned only by the dedicated OTP lifecycle document; that file is absent in this checkout and must be restored before OTP lifecycle work is planned.

## 3. Identified Issues

### CFG-02 — The schema declares settings that do nothing

- **Severity:** Medium
- **Location:** `src/config/env.schema.ts` — `JWT_REFRESH_SECRET` (95), `UV_THREADPOOL_SIZE` (138), `REQUIRE_EMAIL_VERIFICATION` (142), `LOCKOUT_THRESHOLD` (145), `LOCKOUT_DURATION` (146), `LOCKOUT_DECAY` (147), `DEFAULT_LOCALE` (198), `SUPPORTED_LOCALES` (199), `STORE_SIGNUP_IP` (204), `REVOCATION_CACHE_TTL` (218), the `UV_THREADPOOL_SIZE <= ARGON2_MAX_CONCURRENCY` refinement (378-382). Each is also advertised in `.env.example` (lines 22, 36, 39, 41-43, 95-96, 100, 114).
- **Problem:** Nine settings are parsed and defaulted but never read. Two are actively harmful:
  - `JWT_REFRESH_SECRET` is a **required** secret (`secret()` enforces ≥32 chars) that no code path uses. Operators must generate and rotate a secret with no function, and a leak of it has no impact — a false signal in any secret inventory.
  - `UV_THREADPOOL_SIZE` is validated and defaulted **inside the application**, but Node fixes the libuv threadpool size before the process starts. The default `8` in the schema is therefore meaningless, and the cross-field rule only validates a number that cannot take effect.
  - `LOCKOUT_*` describes a DB-backed lockout model that does not exist. Real lockout uses `LOGIN_MAX_FAILED_ATTEMPTS`, `LOGIN_FAILURE_WINDOW_SECONDS`, `LOGIN_LOCK_BASE_SECONDS`, and `LOGIN_LOCK_MAX_SECONDS` with Redis state (`LoginAttemptService`). Two lockout vocabularies invite wrong tuning.
- **Technical reasoning:** A schema is a contract. A key that is accepted and ignored is worse than an unknown key, because validation success implies the setting is honored. This matters most for `STORE_SIGNUP_IP` (a privacy control) and `REQUIRE_EMAIL_VERIFICATION` (a security control): both read as toggles and neither toggles anything.
- **Recommended solution:** Remove the keys, or implement them with a test. Recommended disposition:

| Key | Disposition | Reason |
|---|---|---|
| `JWT_REFRESH_SECRET` | **Remove** | Refresh tokens are opaque and HMAC'd with `HMAC_PEPPERS`; no JWT refresh secret exists. |
| `UV_THREADPOOL_SIZE` | **Remove from schema**; keep in `.env.example` as a process-level setting; add a startup warning in `main.ts` when `Number(process.env.UV_THREADPOOL_SIZE) <= ARGON2_MAX_CONCURRENCY` | Must be set before Node starts; the app can only observe it. |
| `REQUIRE_EMAIL_VERIFICATION` | **Remove** | Signup always verifies by OTP; a false toggle is a security lie. Any change to verification policy is deferred product work. |
| `LOCKOUT_THRESHOLD` / `LOCKOUT_DURATION` / `LOCKOUT_DECAY` | **Remove** | Superseded by the `LOGIN_*` family actually used by `LoginAttemptService`. |
| `DEFAULT_LOCALE` / `SUPPORTED_LOCALES` | **Remove** | i18n uses the `DEFAULT_LANGUAGE` constant and file presence; adding a locale is a code change (`SupportedLanguage`, `src/i18n/<lang>/`). |
| `STORE_SIGNUP_IP` | **Remove** | `UsersService.createUser` always writes `signupIp`; the switch never applied. A configurable signup-IP privacy policy is separate product/privacy work. |
| `REVOCATION_CACHE_TTL` | **Remove** | Fence TTL is `JWT_ACCESS_TTL_SECONDS + 60` in `auth-state.service.ts`; a configurable value would break the documented guarantee. |

### CFG-03 — Configuration access is split between typed, untyped, and raw reads

- **Severity:** Medium
- **Location:**
  - `AppLogger` constructor reads `process.env.LOG_LEVEL` and `process.env.LOG_FILE_PATH` (`logger.service.ts:92-104`); `LOG_FILE_PATH` is not in the schema.
  - `geo.helper.ts` reads `process.env.GEOIP_ENABLED`, `process.env.DEV_MOCK_GEO_IP`, and `process.env.NODE_ENV` (`isGeoIpEnabled`, `resolveClientIp`); `DEV_MOCK_GEO_IP` is not in the schema.
  - `custom-throttler.module.ts:51-59` reads `THROTTLE_SHORT_TTL`, `THROTTLE_SHORT_LIMIT`, `THROTTLE_DEFAULT_TTL`, `THROTTLE_DEFAULT_LIMIT`; none are in the schema, so the defaults silently win.
  - `base.processor.ts:44` reads `QUEUE_WORKERS_ENABLED` as `config.get<boolean>(..., true)`; the key is not in the schema, so `ConfigService` returns the raw string `'false'`, which is **truthy**. The switch cannot turn workers off.
- **Problem:** Four modules bypass the validated configuration, and one of them silently disables an operational kill switch. `THROTTLE_*` cannot be tuned from the environment at all, despite being read as if they could.
- **Technical reasoning:** `ConfigService.get` returns validated, coerced values only for declared keys. For undeclared keys it falls back to `process.env` (a string). `envBoolean` exists precisely to avoid the `'false'`-is-truthy trap, but it only runs for declared keys. This is a single root cause with four symptoms.
- **Recommended solution:**
  1. Add to `loggingShape`: `LOG_FILE_PATH: z.string().optional()`.
  2. Add to `geoIpShape`: `DEV_MOCK_GEO_IP: z.string().optional()` (validate/normalize with `cleanIp` at use).
  3. Standardize on `THROTTLE_SHORT_TTL_SECONDS`, `THROTTLE_SHORT_LIMIT`, `THROTTLE_DEFAULT_TTL_SECONDS`, and `THROTTLE_DEFAULT_LIMIT` in the schema, configuration reader, `.env.example`, and tests, with defaults (`10`, `15`, `60`, `100`). Migrate the current reader names as part of this same change.
  4. Add `QUEUE_WORKERS_ENABLED: envBoolean(true)` to the schema; read with `getOrThrow` (now a real boolean).
  5. Give `AppLogger` explicit options: `constructor(context?: string, options?: { level?: LogLevel; filePath?: string })`, and have `LoggerModule` inject `ConfigService` so the values come from the validated snapshot. Fall back to `process.env` only for unit tests that construct it directly.
  6. Replace the geo raw reads with one frozen snapshot configured once after validation: `configureGeo({ enabled, mockIp, nodeEnv })`, called from `bootstrap()`; `extractGeoInfo` reads the snapshot. The `@Geo()` param decorator stays DI-free.
  7. Keep `NODE_ENV` and `UV_THREADPOOL_SIZE` as the only deliberate process-level settings. Centralize raw environment access in `load-env.ts`; capture the threadpool value before dotenv loading because an in-process `.env` load cannot change Node's already-created libuv pool.

### SEC-02 — Cookie defaults drop `HttpOnly` outside production

- **Severity:** High
- **Location:** `CookieService.getDefaultOptions` — `httpOnly: isProduction` (`cookie.service.ts:27`), where `isProduction = configService.get('NODE_ENV') === 'production'` (19-20).
- **Problem:** In development and test, any cookie written through the default path is readable by JavaScript. `setRefreshToken` and `clearRefreshToken` pass `httpOnly: true` explicitly through `refreshCookieOptions`, so the refresh cookie is safe, but the default is a trap: the next cookie added through `set()` inherits `httpOnly: false`.
- **Technical reasoning:** `HttpOnly` is not a production-only mitigation; its purpose is to keep session material out of `document.cookie` regardless of environment. Making it environment-dependent also means a staging environment with `NODE_ENV=development` behaves differently from production for no reason, which weakens the value of staging.
- **Recommended solution:** Set `httpOnly: true` unconditionally in `getDefaultOptions`, keeping `secure` environment-dependent (`isProduction || COOKIE_SECURE`). `clearCookie` must match the attributes used to set the cookie, and it already merges the same defaults. Add a unit test with `NODE_ENV=development` asserting `httpOnly: true` for both `set` and `clear`.

## 4. Proposed Changes

1. [x] **CFG-03:** declare missing settings; convert raw readers to validated access; add the geo snapshot; inject `ConfigService` into the logger factory; read the workers switch as a boolean. Use the same `THROTTLE_*` names in `env.schema.ts`, `custom-throttler.module.ts`, `.env.example`, and the environment-schema/throttler tests.
2. [x] **CFG-02:** remove all enumerated dead keys and their `.env.example` entries; replace the schema refinement with a startup warning based on the process-start `UV_THREADPOOL_SIZE`; verify unknown legacy settings are stripped.
3. [x] **SEC-02:** set `httpOnly: true`; add the development-mode set/clear cookie test.

Ship in this order: schema additions → reader changes → deletions. Removing a key before its reader is updated breaks startup.

## 5. Before & After Examples

### CFG-02 — removing a false toggle

Before (`env.schema.ts`):

```ts
const authShape = {
  REQUIRE_EMAIL_VERIFICATION: envBoolean(true),
  REUSE_GRACE_SECONDS: positiveInt(20),
  SESSION_ABSOLUTE_TTL: duration('SESSION_ABSOLUTE_TTL', '30d').default('30d'),
  LOCKOUT_THRESHOLD: positiveInt(10),
  LOCKOUT_DURATION: duration('LOCKOUT_DURATION', '15m').default('15m'),
  LOCKOUT_DECAY: duration('LOCKOUT_DECAY', '15m').default('15m'),
  MAX_ACTIVE_SESSIONS: positiveInt(10),
  // ...
};
```

After:

```ts
const authShape = {
  REUSE_GRACE_SECONDS: positiveInt(20),
  SESSION_ABSOLUTE_TTL: duration('SESSION_ABSOLUTE_TTL', '30d').default('30d'),
  MAX_ACTIVE_SESSIONS: positiveInt(10),
  // ...
};
```

### CFG-02 — threadpool becomes an observable process setting

Before (`env.schema.ts`):

```ts
UV_THREADPOOL_SIZE: z.coerce.number().int().min(1).max(1024).default(8),
// ...
if (data.UV_THREADPOOL_SIZE <= data.ARGON2_MAX_CONCURRENCY) {
  addIssue(ctx, 'UV_THREADPOOL_SIZE', 'UV_THREADPOOL_SIZE must exceed ARGON2_MAX_CONCURRENCY');
}
```

After (`main.ts`, after config resolution):

```ts
warnIfInsufficientThreadpoolSize(
  getPreStartThreadpoolSize(),
  config.getOrThrow<number>('ARGON2_MAX_CONCURRENCY'),
  logger,
);
```

`load-env.ts` captures the process-start value before loading dotenv files. A value loaded from `.env` after Node has started is too late to configure libuv, so the example documents that it must be exported or preloaded by the launcher.

### CFG-03 — workers switch

Before (`base.processor.ts`):

```ts
if (!this.config.get<boolean>('QUEUE_WORKERS_ENABLED', true)) {
  this.logger.log(`[${worker.name}] workers disabled on this instance`);
  return;
}
```

After (`env.schema.ts` + reader):

```ts
// queueShape (new, spread into CoreEnvSchema)
const queueShape = {
  QUEUE_WORKERS_ENABLED: envBoolean(true),
};

// base.processor.ts
if (!this.config.getOrThrow<boolean>('QUEUE_WORKERS_ENABLED')) {
  this.logger.log(`[${worker.name}] workers disabled on this instance`);
  return;
}
```

### CFG-03 — logger source of truth

Before (`logger.module.ts`):

```ts
providers: [{ provide: AppLogger, useFactory: () => new AppLogger() }],
```

After:

```ts
providers: [
  {
    provide: AppLogger,
    inject: [ConfigService],
    useFactory: (config: ConfigService) =>
      new AppLogger(undefined, {
        level: config.getOrThrow('LOG_LEVEL', { infer: true }),
        filePath: config.get('LOG_FILE_PATH'),
      }),
  },
],
```

`AppLogger` keeps its `context` first parameter so existing `new AppLogger('test')` constructions in specs still work.

### CFG-03 — geo snapshot

Before (`geo.helper.ts`):

```ts
function isGeoIpEnabled(): boolean {
  const value = process.env.GEOIP_ENABLED?.trim().toLowerCase();
  return value === undefined || !['false', '0', 'no', 'off'].includes(value);
}

if (process.env.NODE_ENV !== 'production' && (!rawIp || isPrivateIp(rawIp)) && process.env.DEV_MOCK_GEO_IP) {
  return cleanIp(process.env.DEV_MOCK_GEO_IP);
}
```

After:

```ts
interface GeoRuntimeConfig {
  enabled: boolean;
  mockIp?: string;
  allowMock: boolean;
}

let runtime: GeoRuntimeConfig = { enabled: true, allowMock: false };

export function configureGeo(config: GeoRuntimeConfig): void {
  runtime = config;
}

// in extractGeoInfo / resolveClientIp
if (runtime.allowMock && runtime.mockIp && (!rawIp || isPrivateIp(rawIp))) {
  return cleanIp(runtime.mockIp);
}
```

Called once from `bootstrap()` after validation:

```ts
configureGeo({
  enabled: env.GEOIP_ENABLED,
  mockIp: env.DEV_MOCK_GEO_IP,
  allowMock: env.NODE_ENV !== 'production',
});
```

### SEC-02 — unconditional HttpOnly

Before (`cookie.service.ts`):

```ts
const defaultOptions: CookieSerializeOptions = {
  httpOnly: isProduction,
  secure: isProduction || cookieSecure,
  sameSite: sameSiteEnv,
  path: '/',
  domain,
};
```

After:

```ts
const defaultOptions: CookieSerializeOptions = {
  httpOnly: true,
  secure: isProduction || cookieSecure,
  sameSite: sameSiteEnv,
  path: '/',
  domain,
};
```

## 6. Dependencies

- **Phase 0** introduced the validated bootstrap snapshot and removed the `TRUST_PROXY_HOPS` default. This phase builds on that `env` value.
- **Phase 1** removed `createLogger` and `IpUtilService`; without those deletions, CFG-03 would have two more raw readers to migrate.
- The throttler settings are consumed only after this phase's schema/reader/env/test names agree. OTP lifecycle internals remain with the dedicated owner document and are not a Phase 3 dependency.
- Phase 4 (INF-05) changes logger internals; this phase only changes the constructor inputs, so the two are compatible.
- `docs/auth-plan.md` fixes the fence TTL; removing `REVOCATION_CACHE_TTL` must not change `REVOCATION_FENCE_TTL_SECONDS`.

## 7. Risk Assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| A deployment sets a key that no longer validates, expecting behavior | Medium | Medium | Zod strips unknown keys by default; startup still succeeds. Call it out in the release note. For `REQUIRE_EMAIL_VERIFICATION` and `STORE_SIGNUP_IP`, state explicitly that behavior was always "on". |
| Removing `LOCKOUT_*` while an operator tuned them | Low | Medium | The keys never had an effect; document the mapping to `LOGIN_*`. |
| `QUEUE_WORKERS_ENABLED` becomes a validated boolean and a value like `enabled` fails validation | Low | High | `envBoolean` returns the raw string for unrecognized values, and `z.boolean()` then fails loudly. That is correct: refuse to start with an ambiguous kill switch. |
| Logger factory injection changes module init order | Low | Medium | `ConfigModule` is global and initialized first; add a module-graph test (`auth.module.spec.ts` already compiles the real graph). |
| Geo snapshot is global mutable state | Low | Low | Set once in `bootstrap()` before `listen`; never mutate afterwards. Freeze the object with `Object.freeze`. |
| `httpOnly: true` breaks a client that reads a non-auth cookie from JS | Low | Medium | Only cookies; the refresh and signup cookies are already `HttpOnly`. Any JS-readable cookie must be created explicitly with `httpOnly: false`. |

## 8. Validation Checklist

### Schema

- [x] `rg "REQUIRE_EMAIL_VERIFICATION|LOCKOUT_THRESHOLD|LOCKOUT_DURATION|LOCKOUT_DECAY|DEFAULT_LOCALE|SUPPORTED_LOCALES|STORE_SIGNUP_IP|REVOCATION_CACHE_TTL|JWT_REFRESH_SECRET" src/` returns no matches.
- [x] `env.schema.ts`, `custom-throttler.module.ts`, `.env.example`, and tests use exactly `THROTTLE_SHORT_TTL_SECONDS`, `THROTTLE_SHORT_LIMIT`, `THROTTLE_DEFAULT_TTL_SECONDS`, and `THROTTLE_DEFAULT_LIMIT`; no old `THROTTLE_SHORT_TTL` or `THROTTLE_DEFAULT_TTL` names remain.
- [x] `env.schema.ts` declares `LOG_FILE_PATH`, `DEV_MOCK_GEO_IP`, the four canonical `THROTTLE_*` keys, and `QUEUE_WORKERS_ENABLED`.
- [x] `.env.example` contains no removed keys and does contain the added ones; `UV_THREADPOOL_SIZE` is documented as pre-start only.
- [x] `env.schema.spec.ts` covers: `QUEUE_WORKERS_ENABLED='false'` → `false`; `'true'` → `true`; an invalid value fails.
- [x] Legacy unknown settings are stripped by Zod; the module-graph test starts with the existing environment successfully.

### Config sources

- [x] `rg "process\.env" src/ --glob '!src/config/load-env.ts'` returns no matches; raw access is centralized in the loader.
- [x] `THROTTLE_SHORT_TTL_SECONDS=5` changes the `short` throttler TTL.
- [x] Environment-schema and throttler tests use the canonical names and prove non-default values reach the throttler configuration.
- [x] `QUEUE_WORKERS_ENABLED=false` prevents the mail worker from running/consuming jobs and emits the disabled log.
- [x] `LOG_FILE_PATH` is honored in production and the level comes from `LOG_LEVEL`.
- [x] The development geo mock is not used when the configured snapshot disallows it (production).

### Cookies

- [x] With `NODE_ENV=development`, `CookieService.set` emits `HttpOnly`.
- [x] With `NODE_ENV=development`, `CookieService.clear` emits matching attributes.
- [x] Refresh and signup cookies are unaffected.

### Regression

- [x] `npm run build`, `npm run lint`, `npm test`, `npm run test:integration` pass.
- [x] The revocation fence TTL is still `JWT_ACCESS_TTL_SECONDS + 60`.

## 9. Acceptance Criteria

- [x] Every remaining `EnvSchema` key is read by at least one code path, and every code read is declared (apart from the documented process-level `NODE_ENV` and `UV_THREADPOOL_SIZE` settings).
- [x] No required secret exists without a consumer; `JWT_REFRESH_SECRET` is gone from the schema and `.env.example`.
- [x] The threadpool constraint is enforced as a startup warning based on the captured process-start value, not a schema default.
- [x] `QUEUE_WORKERS_ENABLED=false` demonstrably disables workers.
- [x] `THROTTLE_*` values are tunable through validated configuration, with identical names in the schema, reader, `.env.example`, and tests.
- [x] Cookies are `HttpOnly` in development, test, and production; `Secure` remains environment-dependent.
- [x] `.env.example`, `env.schema.ts`, and the code agree; legacy unknown settings are stripped and the operator-facing changes are recorded below.

**Release note:** `JWT_REFRESH_SECRET`, `REQUIRE_EMAIL_VERIFICATION`, `STORE_SIGNUP_IP`, the old `LOCKOUT_*`, locale, and revocation-TTL keys were ignored or redundant and are no longer in the schema/example. Rename the old `THROTTLE_SHORT_TTL` and `THROTTLE_DEFAULT_TTL` settings to their canonical `*_TTL_SECONDS` names. Existing `.env` files continue to start because unknown keys are stripped. Verification remains required and signup IP storage remains enabled; login lockout is configured with the `LOGIN_*` variables. `UV_THREADPOOL_SIZE` must be set before Node starts; loading it from the application's dotenv pass cannot resize the already-running process.
