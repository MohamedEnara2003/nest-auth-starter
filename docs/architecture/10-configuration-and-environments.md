# 10: Configuration and Environments

## Contents
- [Configuration architecture](#configuration-architecture)
- [Environment variable groups](#environment-variable-groups)
- [Development, test, and production differences](#development-test-and-production-differences)
- [Startup checks](#startup-checks)
- [Docker and local infrastructure](#docker-and-local-infrastructure)
- [Step-by-step: adding a new environment variable](#step-by-step-adding-a-new-environment-variable)

## Configuration architecture

1. [load-env.ts](../../src/config/load-env.ts) runs at module import time in `main.ts`: records `UV_THREADPOOL_SIZE` before dotenv runs, loads `.env.<NODE_ENV>` then `.env` (first file wins), and expands `${VAR}` references via `dotenv-expand`.
2. [env.schema.ts](../../src/config/env.schema.ts) (`validateEnv`) parses and validates all variables with **Zod** (`zod`), applying defaults and production-only refinements.
3. [config.module.ts](../../src/config/config.module.ts) registers `NestConfigModule.forRoot({ isGlobal: true, cache: true, expandVariables: true, validate: validateEnv })`.

## Environment variable groups

See [.env.example](../../.env.example) and [env.schema.ts](../../src/config/env.schema.ts) for exact types and defaults. Never commit real secrets.

| Group | Variables (non-exhaustive key names) |
|---|---|
| Application & HTTP | `NODE_ENV` (`development`), `PORT` (`3000`), `HOST` (`localhost`), `APP_NAME`, `APP_URL`, `CORS_ORIGINS`, `SWAGGER_ENABLED` (defaults `true` non-prod, `false` prod), `TURNSTILE_SECRET_KEY` (optional) |
| Database | `DB_URL` (**required**), `DB_POOL_MAX` (`20`), `DB_IDLE_TIMEOUT_MS` (`30000`), `DB_CONNECT_TIMEOUT_MS` (`5000`) |
| JWT & Sessions | `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_PRIVATE_KEY_PEM` (**required**), `JWT_PUBLIC_KEY_PEM` (**required**), `JWT_KID`, `JWT_PREVIOUS_PUBLIC_KEYS` (`{}`), `JWT_REFRESH_TOKEN_EXPIRES_IN` (`7d`), `SESSION_ABSOLUTE_TTL` (`30d`), `REUSE_GRACE_SECONDS` (`20`), `MAX_ACTIVE_SESSIONS` (`10`), `SESSION_RETENTION_DAYS` (`30`) |
| Crypto & Argon2 | `HMAC_PEPPERS` (**required** JSON map), `HMAC_PEPPER_CURRENT` (`1`), `REDIS_KEY_SECRET` (**required**, `>=32` chars), `TOTP_ENCRYPTION_KEYS` (**required** JSON map), `TOTP_ENCRYPTION_KEY_CURRENT` (`1`), `ARGON2_MEMORY_KIB` (`19456`), `ARGON2_TIME_COST` (`2`), `ARGON2_PARALLELISM` (`1`), `ARGON2_MAX_CONCURRENCY` (`4`), `ARGON2_QUEUE_TIMEOUT_MS` (`10000`), `UV_THREADPOOL_SIZE` (process-level) |
| Lockouts & Password Reset | `LOGIN_MAX_FAILED_ATTEMPTS` (`5`), `LOGIN_FAILURE_WINDOW_SECONDS` (`900`), `LOGIN_LOCK_BASE_SECONDS` (`60`), `LOGIN_LOCK_MAX_SECONDS` (`3600`), `PASSWORD_RESET_TTL_SECONDS` (`3600`), `PASSWORD_RESET_PATH` (`/reset-password`), `PASSWORD_RESET_RETENTION_DAYS` (`7`) |
| TOTP & OTP | `TOTP_ISSUER`, `TOTP_WINDOW` (`1`), `TOTP_SETUP_TTL_SECONDS` (`600`), `TOTP_MAX_FAILED_ATTEMPTS` (`5`), `TOTP_LOCK_SECONDS` (`900`), `RECOVERY_CODE_MAX_FAILED_ATTEMPTS` (`5`), `RECOVERY_CODE_LOCK_SECONDS` (`900`), `OTP_EXPIRATION_TIME` (`300`), `MAX_RETRY_COUNT` (`5`), `OTP_RESEND_WINDOW_TIME` (`3600`), `MAX_RESEND_COUNT` (`5`), `SHORT_COOLDOWN_TIME` (`60`), `LONG_COOLDOWN_TIME` (`3600`) |
| Throttles | `AUTH_*_LIMIT` / `AUTH_*_TTL_SECONDS` (per-endpoint IP & identifier tiers), `THROTTLE_SHORT_*` (`15` / `10`s), `THROTTLE_DEFAULT_*` (`100` / `60`s) |
| Cookies & Proxy | `COOKIE_SECRET` (**required**), `COOKIE_SECURE` (`false` dev; derived `__Secure-` prefix when true), `COOKIE_SAME_SITE` (`lax`), `COOKIE_PREFIX` (`iam`), `COOKIE_NAME`, `COOKIE_DOMAIN`, `TRUST_PROXY_HOPS` (`1`), `TRUST_PROXY_CIDRS` (mutually exclusive with hops) |
| GeoIP & OAuth | `GEOIP_ENABLED` (`true`), `DEV_MOCK_GEO_IP`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`, `OAUTH_FRONTEND_REDIRECT_URL`, `OAUTH_FRONTEND_LINK_REDIRECT_URL`, `OAUTH_STATE_TTL_SECONDS` (`300`), `OAUTH_HANDOFF_TTL_SECONDS` (`60`), `OAUTH_DISCOVERY_TIMEOUT_MS` (`5000`), `OAUTH_HTTP_TIMEOUT_MS` (`8000`) |
| Redis & Queues | `REDIS_URL` (optional in dev → `redis://localhost:6379`; **required** `rediss://` in prod), `REDIS_COMMAND_TIMEOUT_MS` (`5000`), `QUEUE_WORKERS_ENABLED` (`true`), `ALLOW_INSECURE_INTERNAL_NETWORK` (`false`) |
| Logging & Audit | `LOG_LEVEL` (`info`), `LOG_FILE_PATH` (prod only), `AUDIT_LOG_ENABLED` (`true`), `AUDIT_LOG_RETENTION_DAYS` (`90`), `AUDIT_LOG_CRITICAL_RETENTION_DAYS` (`365`), `AUDIT_LOG_PRUNE_BATCH_SIZE` (`500`), `AUDIT_LOG_PRUNE_MAX_BATCHES` (`200`), `AUDIT_QUERY_TIMEOUT_MS` (`5000`), `TRANSACTION_NESTED_GUARD` (`throw` non-prod / `log` prod) |
| Mail | `MAIL_PROVIDER` (`console` dev; **required** `smtp` in prod), `MAIL_FROM_ADDRESS`, `MAIL_FROM_NAME`, `MAIL_TIMEOUT_MS` (`8000`), `MAIL_RETRY_ATTEMPTS` (`3`), `MAIL_RETRY_BACKOFF_MS` (`500`), `MAILPIT_SMTP_*`, `SMTP_*` |
| Super-admin CLI | `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASS`, `SUPER_ADMIN_NAME` (used only by `npm run init:super-admin`) |

## Development, test, and production differences

- **Development:** Loads `.env.development` then `.env`. `SWAGGER_ENABLED` defaults to `true`, `MAIL_PROVIDER` defaults to `console` (or `mailpit`), `REDIS_URL` defaults to `redis://localhost:6379`.
- **Test:** Unit tests mock `ConfigService`; integration tests load `test/integration/setup.ts`, which forces an isolated `*_integration_test` database and Redis `/15`.
- **Production:** Enforces TLS on PostgreSQL (`sslmode=verify-full`), `rediss://` on Redis, `MAIL_PROVIDER=smtp`, HTTPS `GOOGLE_CALLBACK_URL`, high-entropy secrets, and defaults `SWAGGER_ENABLED=false`.

## Startup checks

Run in [main.ts](../../src/main.ts) before `app.listen`:
- `warnIfInsufficientThreadpoolSize` ([threadpool-warning.ts](../../src/config/checks/threadpool-warning.ts)): warns if `UV_THREADPOOL_SIZE` is smaller than `ARGON2_MAX_CONCURRENCY`.
- `warnIfProductionProxyTrustUnset` ([fastify-trust-proxy.ts](../../src/config/fastify-trust-proxy.ts)): warns in production if neither `TRUST_PROXY_HOPS` nor `TRUST_PROXY_CIDRS` is set.
- `warnIfInsecureInternalNetwork` ([insecure-network-warning.ts](../../src/config/checks/insecure-network-warning.ts)): logs error/security event if `ALLOW_INSECURE_INTERNAL_NETWORK=true`.
- CI check `npm run check:deploy-config` ([deployment-opt-out-check.ts](../../src/config/checks/deployment-opt-out-check.ts)): fails if `ALLOW_INSECURE_INTERNAL_NETWORK=true` appears in production env/deploy files.

## Docker and local infrastructure

- [docker-compose.yml](../../docker-compose.yml) starts `postgres:16-alpine` (host port `5433`), `redis:7-alpine`, `axllent/mailpit:latest`, and `dpage/pgadmin4:latest` (`npm run docker:up` / `prestart:dev`).
- [Dockerfile](../../Dockerfile) is a multi-stage `node:24-alpine` build running as `USER node` on port `3000` with `CMD ["node", "dist/main.js"]`.

## Step-by-step: adding a new environment variable

1. Add the Zod field (and any cross-field `.superRefine` rules) to [src/config/env.schema.ts](../../src/config/env.schema.ts).
2. Add a unit test in `src/config/env.schema.spec.ts` covering defaults and invalid values.
3. Document the variable (with an empty or non-secret example value) in [.env.example](../../.env.example).
4. Update `.env.test`, [test/integration/setup.ts](../../test/integration/setup.ts), and [scripts/export-openapi.mjs](../../scripts/export-openapi.mjs) if the variable is required at boot.
5. Run `npm test && npm run check:deploy-config && npm run openapi:export`.

**When to update this doc:** Whenever env variables, Zod production refinements, startup checks, or Docker/Compose services change.
