# 09: Security Guidelines

## Contents
- [HTTP and transport security](#http-and-transport-security)
- [Cryptography and secret management](#cryptography-and-secret-management)
- [Abuse prevention: throttling, lockouts, and CAPTCHA](#abuse-prevention-throttling-lockouts-and-captcha)
- [Sensitive data handling and redaction](#sensitive-data-handling-and-redaction)
- [Production security requirements](#production-security-requirements)
- [Security checklist for new or modified endpoints](#security-checklist-for-new-or-modified-endpoints)

## HTTP and transport security

Configured in [app.bootstrap.ts](../../src/app.bootstrap.ts):
- **Helmet:** CSP `defaultSrc: ["'none'"]`, `frameAncestors: ["'none'"]`, `frameguard: 'deny'`, `crossOriginOpenerPolicy: 'same-origin'`, `crossOriginResourcePolicy: 'same-site'`, `noSniff`, `hidePoweredBy`, `referrerPolicy: 'strict-origin-when-cross-origin'`. HSTS (`2` years, `includeSubDomains`) is enabled when `NODE_ENV=production && COOKIE_SECURE=true`.
- **Body & timeouts:** Fastify `bodyLimit: 65_536` bytes (`64 KiB`), `requestTimeout: 30_000` ms, `keepAliveTimeout: 65_000` ms.
- **CORS:** Restricted to `APP_URL` + `CORS_ORIGINS` with `credentials: true` and explicit `methods`/`allowedHeaders`/`exposedHeaders`.
- **Cache control:** `installAuthNoStoreHook` ([auth-no-store.hook.ts](../../src/common/http/auth-no-store.hook.ts)) enforces `Cache-Control: no-store` on `/api/v1/(auth|sessions|users|admin)` and sets a safe default elsewhere.
- **Proxy trust:** Configured via `resolveFastifyTrustProxy` ([fastify-trust-proxy.ts](../../src/config/fastify-trust-proxy.ts)) using either `TRUST_PROXY_HOPS` or `TRUST_PROXY_CIDRS` (mutually exclusive).

## Cryptography and secret management

| Primitive | Implementation | Purpose |
|---|---|---|
| Password hashing | [Argon2Service](../../src/infrastructure/crypto/services/argon2.service.ts) + [HashingService](../../src/infrastructure/crypto/services/hashing.service.ts) | Argon2id (`ARGON2_MEMORY_KIB`, `ARGON2_TIME_COST`, `ARGON2_PARALLELISM`) pre-peppered with `PepperService`, bounded by an in-process concurrency semaphore (`ARGON2_MAX_CONCURRENCY`, `ARGON2_QUEUE_TIMEOUT_MS`). |
| Token & identifier HMACs | [PepperService](../../src/infrastructure/crypto/services/pepper.service.ts) | Versioned HMAC-SHA256 (`HMAC_PEPPERS`, `HMAC_PEPPER_CURRENT`) separated by `HashPurpose` (14 distinct purposes). Supports verifying/rehashing across pepper rotations. |
| Redis key digests | [RedisKeyHasherService](../../src/infrastructure/crypto/services/redis-key-hasher.service.ts) | Non-rotating HMAC-SHA256 (`REDIS_KEY_SECRET`) so active lockouts and OTPs survive `HMAC_PEPPER_CURRENT` rotation. |
| TOTP secrets | [EncryptionService](../../src/infrastructure/crypto/services/encryption.service.ts) | AES-256-GCM with versioned keys (`TOTP_ENCRYPTION_KEYS`, `TOTP_ENCRYPTION_KEY_CURRENT`) and `userId` as Additional Authenticated Data (AAD). |
| Access JWTs | [CustomJwtService](../../src/infrastructure/jwt/custom-jwt.service.ts) | RS256 asymmetric keys (`JWT_PRIVATE_KEY_PEM`, `JWT_PUBLIC_KEY_PEM`, `JWT_KID`, `JWT_PREVIOUS_PUBLIC_KEYS`). |
| Cookies | [CookieService](../../src/infrastructure/cookies/cookie.service.ts) | Signed with `COOKIE_SECRET`, `httpOnly: true`. |

**Rules:**
- Never compare password hashes or HMACs directly outside `HashingService` / `PepperService`.
- Never log or return raw secrets, tokens, OTPs, recovery codes, or `EncryptionService` plaintexts.

## Abuse prevention: throttling, lockouts, and CAPTCHA

- **Distributed rate limiting:** `CustomThrottlerGuard` + `RedisThrottlerStorage` ([redis-throttler.storage.ts](../../src/infrastructure/throttler/storage/redis-throttler.storage.ts)) tracks hashed IP and/or normalized identifier buckets per `@AuthThrottle(...)` tier. Fails closed (`503`) if Redis is unavailable.
- **Progressive login lockout:** `LoginAttemptService` (`login-attempt.lua`) locks after `LOGIN_MAX_FAILED_ATTEMPTS` (`5`) within `LOGIN_FAILURE_WINDOW_SECONDS` (`900`), doubling from `LOGIN_LOCK_BASE_SECONDS` (`60`) up to `LOGIN_LOCK_MAX_SECONDS` (`3600`).
- **TOTP & recovery lockouts:** `totp-attempt.lua` (`TOTP_MAX_FAILED_ATTEMPTS=5`, `TOTP_LOCK_SECONDS=900`; `RECOVERY_CODE_MAX_FAILED_ATTEMPTS=5`, `RECOVERY_CODE_LOCK_SECONDS=900`).
- **Step-up lockout:** `step-up-attempt.lua` in `CredentialsModule`.
- **CAPTCHA:** `CaptchaGuard` + `@RequireCaptcha()` ([captcha.module.ts](../../src/infrastructure/captcha/captcha.module.ts)) verifies Cloudflare Turnstile (`TURNSTILE_SECRET_KEY`) on login, signup start, and password-reset request; falls back to `NoopCaptchaVerifier` when `TURNSTILE_SECRET_KEY` is unset.

## Sensitive data handling and redaction

- `AppLogger` passes every message and context object through [redact.util.ts](../../src/common/utils/redact.util.ts).
- `AuditMetadataSanitizer` strips/rejects disallowed keys and caps metadata JSONB at `4096` bytes.
- `SessionResponseDto` masks the last octet/hextet of `ipAddress`.
- `MailModule` hashes recipient addresses in queue logs ([mail-recipient-hash.util.ts](../../src/infrastructure/mail/utils/mail-recipient-hash.util.ts)).

## Production security requirements

Enforced at startup by [env.schema.ts](../../src/config/env.schema.ts) and verified in CI by `npm run check:deploy-config`:
- `DB_URL` must use `sslmode=verify-full` (unless `ALLOW_INSECURE_INTERNAL_NETWORK=true`).
- `REDIS_URL` is required, must use `rediss://`, and must not set `rejectUnauthorized=false` (unless `ALLOW_INSECURE_INTERNAL_NETWORK=true`).
- `MAIL_PROVIDER` must be `smtp` (with TLS).
- `GOOGLE_CALLBACK_URL` must use `https://`.
- `HMAC_PEPPERS`, `TOTP_ENCRYPTION_KEYS`, `COOKIE_SECRET`, and `REDIS_KEY_SECRET` reject placeholder or low-entropy values in production.
- `ALLOW_INSECURE_INTERNAL_NETWORK=true` in production deployment/env files fails `npm run check:deploy-config`.

## Security checklist for new or modified endpoints

1. Is authentication required? Leave `@Public()` off unless unauthenticated access is strictly needed.
2. Is role authorization required? Apply `@AdminController(...)` or `@UseGuards(RolesGuard)` + `@Roles([...])`.
3. Is resource ownership enforced? Scope DB queries by `user.userId`.
4. Is `@AuthThrottle(...)` applied with appropriate IP and/or identifier tiers?
5. If cookie-based and `@Public()`, is `CookieCsrfGuard` satisfied (unsafe method + auth cookie or `@RequireOriginCsrf()`)?
6. Is input validated with a strict DTO (`CustomValidationPipe` `whitelist` + `forbidNonWhitelisted`)?
7. Are responses wrapped in a response DTO (no entity leaks, no secret fields, `no-store` applied)?
8. Are security-relevant outcomes audited via `AuthAuditService` without logging raw PII or secrets?

**When to update this doc:** Whenever cryptographic primitives, rate-limit/lockout mechanisms, CORS/Helmet policies, or production env refinements change.
