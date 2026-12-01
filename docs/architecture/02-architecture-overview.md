# 02: Architecture Overview

## Contents
- [Architecture style](#architecture-style)
- [Layers](#layers)
- [Dependency rules](#dependency-rules)
- [Application bootstrap](#application-bootstrap)
- [Request lifecycle](#request-lifecycle)
- [Module communication](#module-communication)
- [Lifecycle and shutdown](#lifecycle-and-shutdown)
- [Design principles observed in the code](#design-principles-observed-in-the-code)

## Architecture style

The starter is a **modular monolith** built from NestJS modules. It does **not** implement Clean Architecture, Hexagonal Architecture or DDD: there are no domain/application/infrastructure rings inside a feature, no aggregate roots, and no repository interfaces in the domain. TypeORM entities are used directly by services and repositories.

The patterns it does use:

| Pattern | Where |
|---|---|
| Layered **Controller → Service → Repository** inside each feature | e.g. `sessions.controller.ts` → `sessions.service.ts` → `repositories/session.repository.ts` |
| **Custom repository** wrapping a TypeORM `Repository<T>`, with an optional `EntityManager` parameter | `BaseRepository` in [base.repository.ts](../../src/infrastructure/database/base.repository.ts) |
| **Unit of work with post-commit callbacks** | `TransactionService.runInTransaction` / `afterCommit` / `afterExit` |
| **Ports via DI tokens** (a small amount of hexagonal style) | `CAPTCHA_VERIFIER` (Turnstile or no-op), `AUTH_CLAIMS_CONTRIBUTOR`, `REDIS_CLIENT`, mail providers |
| **Facade / orchestrator services** | `AuthService` delegates to `LoginService`, `SignupService`, `RefreshService`, `PasswordManagementService`, `OAuthAuthService` |
| **Domain events** (in-process) for auditing | `EventEmitter2`: `AUDIT_RECORD_EVENT` and `SECURITY_EVENTS.*` → `AuthAuditListener` |
| **Atomic Redis state machines** | Lua scripts in `*/lua/*.lua` |
| **Producer / processor** for async work | `BaseProducer` / `BaseProcessor` (BullMQ), mail queue |

## Layers

```text
src/
├── main.ts / app.bootstrap.ts / app.module.ts   composition root
├── config/          environment loading, Zod validation, startup checks
├── common/          global cross-cutting concerns (no business logic)
├── infrastructure/  technical adapters (DB, Redis, JWT, cookies, crypto, mail, queue, throttler, captcha)
├── modules/         business features (iam/*, health)
├── i18n/            translation JSON (en, ar)
└── scripts/         standalone CLI contexts (super-admin bootstrap)
```

| Layer | Responsibility | Examples |
|---|---|---|
| `config` | Load `.env.<NODE_ENV>` then `.env`, validate with Zod, run startup warnings | `env.schema.ts`, `load-env.ts`, `checks/*` |
| `common` | Request context, logging, i18n, the global pipe, interceptors and filter, decorators, shared enums, types and pagination DTOs | `CommonModule` (global) |
| `infrastructure` | Adapters to external systems and reusable technical services | `DatabaseModule`, `RedisModule`, `CryptoModule`, `CustomJwtModule` |
| `modules` | Business use cases, HTTP controllers, entities, repositories | `IamModule`, `HealthModule` |

## Dependency rules

The intended direction, which is mostly followed (see the exceptions below):

```text
modules  ──►  infrastructure  ──►  common  ──►  config
   └──────────────────────────────►  common
```

1. `common/` and `infrastructure/` must not import from `modules/`. This holds for runtime code. The one exception is a test file (`common/decorators/validations/second-factor.decorator.spec.ts`) that imports feature DTOs.
2. Feature modules depend on each other only through **exported providers** of the imported module.
3. The feature graph is acyclic. `forwardRef` is not used anywhere.
4. Shared contracts between features live in `common/` (e.g. `SystemRoleEnum`, `SECURITY_EVENTS`) or in the leaf module that owns them (e.g. `AuthAuditService`).

Exceptions found: `AppModule` registers guard classes defined in `modules/iam/auth/guards`, and the super-admin CLI module uses a non-exported sessions provider. See [17 § Findings](17-architecture-decisions.md#architecture-findings-and-recommendations).

## Application bootstrap

From [main.ts](../../src/main.ts) and [app.bootstrap.ts](../../src/app.bootstrap.ts):

1. `load-env.ts` side-effect: read `.env.<NODE_ENV>` and `.env` (the env-specific file wins), then `dotenv-expand`.
2. `validateEnv(process.env)` with the Zod schema. An invalid environment aborts startup.
3. `configureGeo(...)` (GeoIP enablement, dev mock IP).
4. `NestFactory.create(AppModule, createFastifyAdapter(env), { bufferLogs: true })`. The adapter sets `trustProxy`, `bodyLimit` 64 KiB, `requestTimeout` 30 s and `keepAliveTimeout` 65 s.
5. `app.useLogger(AppLogger)`.
6. Startup warnings: libuv threadpool vs `ARGON2_MAX_CONCURRENCY`, production proxy trust not set, `ALLOW_INSECURE_INTERNAL_NETWORK`, empty `CORS_ORIGINS` in production.
7. `configureApp`: `@fastify/cookie` (signed with `COOKIE_SECRET`) → `installRequestContextHook` → `@fastify/helmet` → `installAuthNoStoreHook` → `setGlobalPrefix('api/v1')` → CORS (`APP_URL` + `CORS_ORIGINS`, credentials) → Swagger, if `SWAGGER_ENABLED`.
8. `enableShutdownHooks()`, then `listen(PORT, HOST)`.

Module registration order in `AppModule`: `ConfigModule`, `ScheduleModule.forRoot()`, `EventEmitterModule.forRoot()`, `CommonModule`, then the infrastructure modules (`DatabaseModule`, `RedisModule`, `CustomThrottlerModule`, `CookieModule`, `CustomJwtModule`, `QueueModule`), then features (`IamModule`, `HealthModule`).

## Request lifecycle

See the [request lifecycle diagram](diagrams/application-request-lifecycle.md). In summary:

1. Fastify hooks: cookie parsing → CLS request context (`requestId` is always server-generated; a valid client `X-Request-Id` UUID is kept as `clientRequestId`) → Helmet.
2. Global `APP_GUARD`s, **in this order**: `CookieCsrfGuard` → `AccessTokenGuard` → `CustomThrottlerGuard`.
3. Route guards: `RolesGuard` (through `@AdminController` or `@UseGuards(RolesGuard)` + `@Roles`), and `CaptchaGuard` (through `@UseGuards(CaptchaGuard)` + `@RequireCaptcha()`).
4. Interceptors: `RequestIdInterceptor`, then `ResponseInterceptor` (success envelope).
5. `CustomValidationPipe` (global `APP_PIPE`).
6. Handler → service → repository / Redis / queue.
7. `AllExceptionFilter` (global `APP_FILTER`) formats every error.
8. The `onSend` hook sets `Cache-Control: no-store`.

## Module communication

| Mechanism | Used for | Example |
|---|---|---|
| Direct DI of an exported provider | Synchronous calls between modules | `AuthModule` injects `UsersService`, `SessionsService`, `TotpService` |
| `EventEmitter2` (async listeners) | Audit side effects that must not block or fail the request | `AuthAuditService.record()` emits `AUDIT_RECORD_EVENT`; `TotpService` emits `SECURITY_EVENTS.TOTP_LOCKED` |
| BullMQ queue | Outbound email | `MailProducer` → `mail` queue → `MailProcessor` |
| Redis shared state | Cross-request and cross-replica auth state | `AuthStateService` (session `jti` and revocation fence) |
| DI token ports | Swappable adapters | `CAPTCHA_VERIFIER`, `AUTH_CLAIMS_CONTRIBUTOR` |

## Lifecycle and shutdown

- `DatabaseModule` logs connection status in `onModuleInit` and destroys the `DataSource` in `onModuleDestroy`.
- `enableShutdownHooks()` lets SIGTERM run `onModuleDestroy` / `onApplicationShutdown` for TypeORM, BullMQ workers and Redis.
- Cron jobs (`@Cron`) run in every replica. Jobs that must run once per cluster take a Redis lock first (`auth:lock:cron:<name>` in `SessionMaintenanceService`). **Requires verification**: whether every cron uses a lock, or relies on `FOR UPDATE SKIP LOCKED`.

## Design principles observed in the code

- **Fail closed on security state.** If Redis is unavailable, `RedisUnavailableError` becomes HTTP 503. Auth and throttling never fall back to allowing the request.
- **Store no secrets in plaintext.** Passwords use Argon2id. Tokens, codes and identifiers use versioned HMAC peppers. TOTP secrets use AES-256-GCM. Redis keys use HMAC digests of identifiers.
- **Uniform responses** to prevent account enumeration: generic login errors, a dummy password verify, and 202 on signup/reset regardless of whether the account exists.
- **Side effects run after commit.** Redis fencing, cookies, mail and audit events run after a successful DB commit.
- **Explicit over magic**: `synchronize: false`, explicit migrations, named indexes and constraints, and centrally configured named throttlers.
