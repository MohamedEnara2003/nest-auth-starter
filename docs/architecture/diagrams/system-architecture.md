# System Architecture Diagram

Only components that exist in the code are shown. Related docs: [02-architecture-overview.md](../02-architecture-overview.md), [11-infrastructure-redis-queues-events.md](../11-infrastructure-redis-queues-events.md).

```mermaid
flowchart LR
    Client["Browser / API client"]

    subgraph App["NestJS 12 on Fastify 5 (single process)"]
        direction TB
        Hooks["Fastify plugins and hooks: cookie, request-context, helmet, no-store, CORS"]
        Guards["Global guards: CookieCsrfGuard, AccessTokenGuard, CustomThrottlerGuard"]
        Pipeline["Route guards (RolesGuard, CaptchaGuard), interceptors (RequestId, Response), CustomValidationPipe"]
        Filter["AllExceptionFilter"]

        subgraph Features["Feature modules (src/modules)"]
            IAM["IamModule: auth, users, sessions, credentials, otp, totp, oauth, auth-audit"]
            Health["HealthModule"]
        end

        subgraph Infra["Infrastructure modules (src/infrastructure)"]
            DB["DatabaseModule (TypeORM + TransactionService)"]
            RedisM["RedisModule (ioredis, CacheService, AuthStateService)"]
            Throttle["CustomThrottlerModule (Redis storage)"]
            JWT["CustomJwtModule (RS256)"]
            Cookie["CookieModule"]
            Crypto["CryptoModule (Argon2, HMAC peppers, AES-GCM)"]
            Queue["QueueModule (BullMQ)"]
            Mail["MailModule (producer + processor)"]
            Captcha["CaptchaModule (Turnstile or no-op)"]
        end

        Common["CommonModule (global): CLS context, logger, i18n, interceptors, pipe, filter"]
        Cron["ScheduleModule crons + EventEmitter2"]
    end

    PG[("PostgreSQL 16")]
    Redis[("Redis 7")]
    SMTP["SMTP / Mailpit / console"]
    Google["Google OIDC"]
    Turnstile["Cloudflare Turnstile"]

    Client --> Hooks --> Guards --> Pipeline --> Features
    Features -. errors .-> Filter
    IAM --> Infra
    Health --> DB
    Health --> RedisM
    Health --> Queue
    DB --> PG
    RedisM --> Redis
    Throttle --> Redis
    Queue --> Redis
    Mail --> Queue
    Mail --> SMTP
    IAM --> Google
    Captcha --> Turnstile
    Cron --> IAM
```

Notes:
- There is one deployable process. HTTP serving, BullMQ workers (when `QUEUE_WORKERS_ENABLED=true`) and cron jobs all run in it.
- No metrics or tracing exporter is wired up. `@nestjs/observe` is listed in `package.json` but nothing in `src/` imports it.
