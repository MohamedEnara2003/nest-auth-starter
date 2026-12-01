# 11: Infrastructure — Redis, Queues, and Events

## Contents
- [PostgreSQL vs Redis state boundary](#postgresql-vs-redis-state-boundary)
- [Redis connection, prefixes, and key hashing](#redis-connection-prefixes-and-key-hashing)
- [Redis state, Lua scripts, and failure semantics](#redis-state-lua-scripts-and-failure-semantics)
- [BullMQ queues and mail pipeline](#bullmq-queues-and-mail-pipeline)
- [Event infrastructure and scheduled jobs](#event-infrastructure-and-scheduled-jobs)

## PostgreSQL vs Redis state boundary

| Store | What lives there | Characteristics |
|---|---|---|
| **PostgreSQL** | `users`, `user_credentials`, `password_reset_tokens`, `user_sessions`, `user_totp_credentials`, `user_recovery_codes`, `user_oauth_accounts`, `auth_audit_logs`, `two_factor_legacy_reset_notices` | Permanent, transactional source of truth. Survives Redis restarts. |
| **Redis** | Active access-token `jti` per session, session revocation fences, OTP codes & cooldowns, signup claim/token state, login/TOTP/step-up attempt counters & lockouts, login 2FA challenges, OAuth state/PKCE/handoff, rate-limit buckets, BullMQ job state, cron/audit distributed locks | Ephemeral, TTL-bounded operational state. All security-critical paths **fail closed** (`503 SERVICE_UNAVAILABLE`) when Redis is down. |

## Redis connection, prefixes, and key hashing

- **Client:** [redis.provider.ts](../../src/infrastructure/redis/redis.provider.ts) creates an `ioredis` client (`REDIS_CLIENT`) with `enableReadyCheck: true`, `enableAutoPipelining: true`, `maxRetriesPerRequest: 3`, and `commandTimeout: REDIS_COMMAND_TIMEOUT_MS` (`5000` ms).
- **Key builder:** `buildRedisKey(namespace, ...segments)` ([redis.constants.ts](../../src/infrastructure/redis/constants/redis.constants.ts)) enforces non-empty segments and rejects unexpected colons (allowing `{tag}:id` cluster hash-tags).
- **Prefixes (`REDIS_PREFIXES`):** `cache`, `throttler`, `auth`, `otp`, `login-attempt`, `signup-token`, `signup-claim`, `lock`, `queue`.
- **Key hashing:** `RedisKeyHasherService` hashes emails, user IDs, and IPs with `REDIS_KEY_SECRET` (`HashPurpose` domain separation) before placing them in Redis keys, keeping PII out of Redis keyspaces and preserving active lockouts across `HMAC_PEPPER_CURRENT` rotations.

## Redis state, Lua scripts, and failure semantics

- **Session fencing ([AuthStateService](../../src/infrastructure/redis/services/auth-state.service.ts)):**
  - `auth:at:{<sid>}` — active access-token `jti`, TTL = remaining token lifetime.
  - `auth:revoked:{<sid>}` — revocation tombstone, TTL = `JWT_ACCESS_TTL_SECONDS + 60` (`660`s).
  - `setActiveJtiUnlessRevoked` uses a Lua script so a stale refresh cannot resurrect a revoked session.
- **Caching ([CacheService](../../src/infrastructure/redis/services/cache.service.ts)):** `get`, `set`, `del`, `getOrSet` under `cache:` prefix (`DEFAULT_CACHE_TTL_SECONDS = 300`).
- **Pending-state & attempt Lua scripts:**
  - `src/infrastructure/redis/lua/`: `claim-pending-state.lua`, `consume-pending-state.lua`, `release-pending-state.lua`, `lock-ttl.lua`, `reset-attempt.lua`.
  - `src/modules/iam/otp/lua/`: `request-otp.lua`, `verify-otp.lua`, `acquire-mail-slot.lua`, `rollback-mail-slot.lua`, `rollback-request-otp.lua`.
  - `src/modules/iam/auth/lua/`: `login-attempt.lua`, `claim-signup-token.lua`, `release-signup-token.lua`.
  - `src/modules/iam/totp/lua/`: `totp-attempt.lua`.
  - `src/modules/iam/credentials/lua/`: `step-up-attempt.lua`.
- **Distributed locks:** `SET ... NX EX` via Redis for single-cluster cron runs (e.g., `auth:lock:cron:session-auth-reconcile`, `auth:lock:cron:session-expired-cleanup`, `auth:lock:cron:password-reset-cleanup`) and audit pruning.
- **Failure semantics:** `withRedisUnavailable` ([redis.errors.ts](../../src/infrastructure/redis/redis.errors.ts)) wraps Redis calls into `RedisUnavailableError`, which `AllExceptionFilter` maps to HTTP `503 SERVICE_UNAVAILABLE`. `AccessTokenGuard`, `CustomThrottlerGuard`, `AuthStateService`, and auth flows fail closed.

## BullMQ queues and mail pipeline

- **Configuration:** [queue.module.ts](../../src/infrastructure/queue/queue.module.ts) (`@Global()`) and [queue.config.ts](../../src/infrastructure/queue/queue.config.ts) (`maxRetriesPerRequest: null` as required by BullMQ). Currently registers one queue: `QUEUE_NAMES.MAIL` (`'mail'`, concurrency `5`, `attempts: 3`, exponential backoff `1000` ms).
- **Base classes:**
  - [BaseProducer](../../src/infrastructure/queue/base/base.producer.ts) — shared enqueue helper with structured logging.
  - [BaseProcessor](../../src/infrastructure/queue/base/base.processor.ts) — extends `WorkerHost`, attaches `failed`/`error`/`stalled` listeners, and **pauses/skips worker execution** when `QUEUE_WORKERS_ENABLED=false` (`worker.close()` / disabled log).
  - `@QueueProcessor` ([queue-processor.decorator.ts](../../src/infrastructure/queue/base/queue-processor.decorator.ts)) — wraps `@Processor(name, { concurrency })`.
- **Mail pipeline (`src/infrastructure/mail/`):** `MailProducer` enqueues typed jobs → `MailProcessor` renders HTML via `MailTemplatesService` (with `html-sanitizer.util.ts`) and dispatches through `MAIL_PROVIDER` (`ConsoleMailProvider`, `MailpitProvider`, or `SmtpMailProvider`).

## Event infrastructure and scheduled jobs

- **Event bus (`EventEmitterModule.forRoot()`):** Used for async audit recording (`AUDIT_RECORD_EVENT` in `AuthAuditService`) and cross-module security events (`SECURITY_EVENTS.*` in `src/common/events/security.events.ts` consumed by `AuthAuditListener`).
- **Scheduled jobs (`ScheduleModule.forRoot()`):**
  - `SessionMaintenanceService`: every 5 min (reconcile Redis auth state) & daily 3 AM (expired session cleanup), guarded by Redis `NX` cron locks.
  - `PasswordResetCleanupService`: daily 3 AM, guarded by Redis `NX` cron lock.
  - `AuthAuditMaintenanceService`: daily 4 AM (retention pruning in bounded batches with `app.audit_prune` session config).
  - `LegacyTwoFactorResetNotifier`: every 5 min (`FOR UPDATE OF n SKIP LOCKED` for multi-replica safety).

**When to update this doc:** Whenever Redis key prefixes, Lua scripts, queues, event channels, or cron jobs are added or changed.
