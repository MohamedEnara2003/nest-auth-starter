# 03: Module Structure

## Contents
- [Top-level source layout](#top-level-source-layout)
- [Feature modules vs infrastructure modules](#feature-modules-vs-infrastructure-modules)
- [Feature module layout](#feature-module-layout)
- [Infrastructure module layout](#infrastructure-module-layout)
- [Common/shared components](#commonshared-components)
- [Placement rules](#placement-rules)

## Top-level source layout

```text
src/
├── main.ts                 # Entry point: env validation, Fastify adapter, startup checks, listen
├── app.bootstrap.ts        # Fastify plugins, hooks, Helmet, global prefix, CORS, Swagger
├── app.module.ts           # Root module: imports + global APP_GUARDs
├── config/                 # Env loading, Zod schema, Fastify trust-proxy, startup checks
├── common/                 # Global cross-cutting primitives (no business logic)
├── infrastructure/         # Technical adapters (DB, Redis, Crypto, JWT, Cookies, Mail, Queue, Throttler, Captcha)
├── modules/                # Business features (iam/*, health)
├── i18n/                   # Translation JSON files (en/, ar/)
└── scripts/                # Standalone CLI Nest contexts (super-admin/)
```

## Feature modules vs infrastructure modules

| Aspect | Feature modules (`src/modules/`) | Infrastructure modules (`src/infrastructure/`) |
|---|---|---|
| Purpose | Business use cases, HTTP endpoints, domain persistence | Reusable technical adapters to external systems or primitives |
| Examples | `IamModule` (`auth`, `users`, `sessions`, `credentials`, `otp`, `totp`, `oauth`, `auth-audit`), `HealthModule` | `DatabaseModule`, `RedisModule`, `CryptoModule`, `CustomJwtModule`, `CookieModule`, `QueueModule`, `MailModule`, `CustomThrottlerModule`, `CaptchaModule` |
| Controllers | Yes (`auth`, `users`, `sessions`, `auth-audit`, `health`) | No (except `CaptchaGuard` which is an HTTP guard) |
| TypeORM Entities | Yes, owned by the feature sub-module | Only `AbstractEntity` / `AbstractCreatedEntity` base classes |
| `@Global()` | Never | Several are `@Global()` (`RedisModule`, `CookieModule`, `CustomJwtModule`, `QueueModule`, `CustomThrottlerModule`) |
| Allowed imports | `common/`, `config/`, `infrastructure/`, and exported providers from other feature modules | `common/`, `config/`, and other `infrastructure/` modules (never `modules/`) |

## Feature module layout

Feature modules live under `src/modules/<domain>/`. IAM is grouped as a bounded aggregate under [src/modules/iam/iam.module.ts](../../src/modules/iam/iam.module.ts), with each capability in its own sub-directory:

```text
src/modules/iam/sessions/
├── sessions.module.ts
├── sessions.controller.ts
├── sessions.controller.spec.ts
├── sessions.service.ts
├── sessions.service.spec.ts
├── dtos/
│   ├── revoke-sessions-query.dto.ts
│   └── session-response.dto.ts
├── entities/
│   └── user-session.entity.ts
├── enums/
│   └── session-revoke-reason.enum.ts
├── interfaces/
│   ├── session-projection.interface.ts
│   └── session.interface.ts
├── repositories/
│   └── session.repository.ts
└── services/
    ├── session-maintenance.service.ts
    ├── session-maintenance.service.spec.ts
    ├── session-revocation-writer.service.ts
    └── session-revocation-writer.service.spec.ts
```

Other folders that appear in feature sub-modules when needed:
- `controllers/` — used when a sub-module has multiple controllers (e.g., `users/controllers/users.controller.ts` and `users/controllers/admin-users.controller.ts`).
- `guards/` — feature-specific guards (e.g., `auth/guards/access-token.guard.ts`, `auth/guards/cookie-csrf.guard.ts`).
- `lua/` — atomic Redis Lua scripts owned by that sub-module (e.g., `auth/lua/`, `otp/lua/`, `totp/lua/`, `credentials/lua/`).
- `helpers/` — pure or stateless domain helpers (e.g., `totp/helpers/second-factor-step-up.helper.ts`).
- `events/` and `listeners/` — domain event payloads and `@OnEvent` listeners (e.g., `auth-audit/events/auth-audit.event.ts`, `auth-audit/listeners/auth-audit.listener.ts`).
- `constants/` — module-scoped constants (e.g., `oauth/constants/oauth.constants.ts`, `auth-audit/constants/audit.constants.ts`).

## Infrastructure module layout

Each infrastructure capability lives in its own folder under `src/infrastructure/<capability>/`:
- `<capability>.module.ts` — Nest module wiring.
- `services/` or top-level `*.service.ts` — adapter services.
- `providers/` — swappable implementations (e.g., `mail/providers/{console-mail,mailpit,smtp-mail}.provider.ts`).
- `lua/` — shared Redis Lua scripts (`redis/lua/`).
- `migrations/` — TypeORM PostgreSQL migrations (`database/migrations/`).
- `base/` — abstract base classes (`queue/base/{base.processor,base.producer,queue-processor.decorator}.ts`).

> **Note:** `src/infrastructure/queue/index.ts` is the only barrel file (`index.ts`) in `src/`. New modules should **not** add barrel files; import specific files directly with `.js` extensions.

## Common/shared components

`src/common/` is wired via `@Global()` [CommonModule](../../src/common/common.module.ts) and contains:

| Folder | Responsibility | Key files |
|---|---|---|
| `constants/` | Shared constants | `api.constants.ts`, `email.constants.ts`, `password.constants.ts` |
| `context/` | `nestjs-cls` typed request context | `request-context.service.ts`, `request-context.interface.ts` |
| `decorators/` | Route/param/validation decorators | `public.decorator.ts`, `roles.decorator.ts`, `admin/admin-controller.decorator.ts`, `auth-throttle.decorator.ts`, `require-captcha.decorator.ts`, `current-user.decorator.ts`, `response-message.decorator.ts`, `geo.decorator.ts`, `agent-info.decorator.ts`, `validations/*` |
| `enums/` | Cross-module enums | `roles.enum.ts`, `device.enum.ts`, `otp-type.enum.ts` |
| `events/` | Shared event names & payloads | `security.events.ts` |
| `exceptions/` | `AppException` & `ErrorCode` | `app.exception.ts`, `error-code.enum.ts` |
| `filters/` | Global `AllExceptionFilter` | `all-exception.filter.ts` |
| `guards/` | Cross-cutting guards | `roles.guard.ts`, `custom-throttler.guard.ts` |
| `helpers/` | Stateless request helpers | `agent-info.helper.ts`, `geo.helper.ts` |
| `http/` | Fastify lifecycle hooks | `request-context.hook.ts`, `auth-no-store.hook.ts`, `no-store-header.ts` |
| `i18n/` | `AppI18nModule` & typed service | `i18n.module.ts`, `custom-i18n.service.ts`, `generated/i18n.generated.ts` |
| `interceptors/` | Global `RequestIdInterceptor` & `ResponseInterceptor` | `interceptors.module.ts`, `request-id.interceptor.ts`, `response.interceptor.ts` |
| `logger/` | `AppLogger` & file writer | `logger.service.ts`, `log-file-writer.service.ts`, `logger.types.ts` |
| `pagination/` | Shared pagination DTOs & cursor codec | `cursor.codec.ts`, `pagination.types.ts`, `pagination.constants.ts`, `dtos/*` |
| `pipes/` | Global `CustomValidationPipe` | `custom-validation.pipe.ts` |
| `swagger/` | Swagger setup & envelope decorators | `swagger-setup.ts`, `api-envelope.decorator.ts`, `swagger-response.dto.ts` |
| `types/` | Shared TS interfaces & Fastify augmentation | `authenticated-user.model.ts`, `response.model.ts`, `error.model.ts`, `fastify.d.ts` |
| `utils/` | Pure utilities | `redact.util.ts`, `ip.util.ts`, `cidr.util.ts`, `trust-proxy.ts` |

## Placement rules

| Component | Where to place it |
|---|---|
| HTTP endpoint handler | `<module>/<module>.controller.ts` or `<module>/controllers/<name>.controller.ts` |
| Primary facade / orchestrator | `<module>/<module>.service.ts` |
| Sub-domain / maintenance service | `<module>/services/<name>.service.ts` |
| TypeORM entity | `<module>/entities/<name>.entity.ts` (discovered automatically by `dist/**/*.entity.js`) |
| Repository | `<module>/repositories/<name>.repository.ts` (extending `BaseRepository<T>`) |
| Request / response DTOs | `<module>/dtos/<name>.dto.ts` |
| Module-local interfaces / enums / constants | `<module>/interfaces/`, `<module>/enums/`, `<module>/constants/` |
| Cross-module enums, events, decorators, types | `src/common/enums/`, `src/common/events/`, `src/common/decorators/`, `src/common/types/` |
| Guards | `src/common/guards/` if cross-cutting, `src/infrastructure/<cap>/` if infra-backed (`CaptchaGuard`), or `<module>/guards/` if feature-owned |
| Pipes, filters, interceptors | `src/common/pipes/`, `src/common/filters/`, `src/common/interceptors/` |
| Co-located unit tests | `<target>.spec.ts` next to the file under test |
| Integration / migration / E2E tests | `test/*.int-spec.ts`, `test/*.migration.int-spec.ts`, `test/*.e2e-spec.ts` |

**When to update this doc:** Whenever a new top-level folder, IAM sub-module, or standalone feature module is added or reorganized.
