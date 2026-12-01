# AGENTS.md

Instructions for AI coding agents working in `nest-auth-starter`.

## 1. Project Overview

`nest-auth-starter` is a production-oriented **NestJS 12 + Fastify 5 + TypeScript 6 (ESM)** Identity & Access Management (IAM) starter kit backed by PostgreSQL 16 (TypeORM), Redis 7 (`ioredis` + Lua), BullMQ, and Vitest 4. It provides hardened authentication (signup/OTP, password login, progressive lockouts, TOTP 2FA, recovery codes, Google OIDC PKCE, rotating refresh cookies, RS256 access tokens, Redis session fencing, and immutable auth audit logs) and serves as the foundation for new backend projects.

## 2. Architecture Summary

- **Style:** **Modular monolith** with four explicit layers: `src/config/` → `src/common/` (`@Global()`) → `src/infrastructure/` → `src/modules/` (`iam/*`, `health`). It does **not** use Clean/Hexagonal/DDD rings; features follow **Controller → Service → Repository (`BaseRepository<T>`)**.
- **Dependency direction:** `modules/*` may import `infrastructure/*`, `common/*`, `config/*`, and exported providers of sibling/leaf feature modules. `common/` and `infrastructure/` must **never** import from `modules/`.
- **Request pipeline:** Fastify hooks (`@fastify/cookie`, `requestContext`, `@fastify/helmet`, `authNoStore`) → global `APP_GUARD`s (`CookieCsrfGuard` → `AccessTokenGuard` → `CustomThrottlerGuard`) → route guards (`RolesGuard`, `CaptchaGuard`) → `RequestIdInterceptor` / `ResponseInterceptor` → `CustomValidationPipe` → handler → `AllExceptionFilter`.

## 3. Mandatory Documentation Reading

Read the relevant docs under [docs/architecture/](docs/architecture/README.md) **before** making changes:

| Task | Required reading |
|---|---|
| First orientation | [01-project-context](docs/architecture/01-project-context.md), [02-architecture-overview](docs/architecture/02-architecture-overview.md) |
| New feature module | [03-module-structure](docs/architecture/03-module-structure.md), [05-module-development-guide](docs/architecture/05-module-development-guide.md) |
| Changing module imports / boundaries | [04-module-boundaries-and-dependencies](docs/architecture/04-module-boundaries-and-dependencies.md), [module-dependency-map](docs/architecture/diagrams/module-dependency-map.md) |
| Database / entities / migrations | [06-database-architecture](docs/architecture/06-database-architecture.md), [database-architecture](docs/architecture/diagrams/database-architecture.md) |
| API endpoints / DTOs / Swagger | [07-api-design-guidelines](docs/architecture/07-api-design-guidelines.md), [13-error-handling-and-validation](docs/architecture/13-error-handling-and-validation.md) |
| Auth, sessions, tokens, cookies, roles | [08-authentication-and-authorization](docs/architecture/08-authentication-and-authorization.md), [09-security-guidelines](docs/architecture/09-security-guidelines.md), [authentication-flow](docs/architecture/diagrams/authentication-flow.md) |
| Redis, Lua, BullMQ queues, events, crons | [11-infrastructure-redis-queues-events](docs/architecture/11-infrastructure-redis-queues-events.md) |
| Logging, correlation IDs, audit, health | [12-logging-and-audit](docs/architecture/12-logging-and-audit.md) |
| Environment variables / Docker / CI | [10-configuration-and-environments](docs/architecture/10-configuration-and-environments.md) |
| Refactoring / style | [02-architecture-overview](docs/architecture/02-architecture-overview.md), [04-module-boundaries-and-dependencies](docs/architecture/04-module-boundaries-and-dependencies.md), [15-code-conventions](docs/architecture/15-code-conventions.md) |
| Writing / running tests | [14-testing-strategy](docs/architecture/14-testing-strategy.md) |
| Workflow & architectural decisions | [16-development-workflow](docs/architecture/16-development-workflow.md), [17-architecture-decisions](docs/architecture/17-architecture-decisions.md) |

Procedural skills in `.agents/skills/` (`nestjs-auth-feature`, `typeorm-migration-workflow`, `backend-architecture-plan`) complement these docs.

## 4. Architectural Rules

- **Maintain module boundaries:** Keep `common/` and `infrastructure/` free of `modules/` imports; inject only exported providers across feature modules.
- **No circular dependencies:** `forwardRef()` is not used anywhere and must not be introduced without explicit approval.
- **Keep ESM `.js` imports & aliases:** Always append `.js` to relative and `@common/*`, `@config/*`, `@infrastructure/*`, `@modules/*`, `@i18n/*` imports. Do not add `index.ts` barrel files.
- **Fastify types only:** Always use `FastifyRequest` and `FastifyReply`; never import Express types.
- **Database safety:** Never enable `synchronize` or `migrationsRun` (both are `false`). Never edit already-applied migrations. Always run `npm run build` before migration commands and verify zero schema drift (`schemaDiff.upQueries === []`) via `npm run test:migrations`.
- **Transactions & side effects:** Wrap multi-step DB writes in `TransactionService.runInTransaction(async (manager) => ...)` and pass `manager` down—never nest `runInTransaction`. Run Redis fencing, cookies, mail, and audit events via `TransactionService.afterCommit(manager, cb)`.
- **Security invariants:** Never reorder global `APP_GUARD`s (`CookieCsrfGuard` → `AccessTokenGuard` → `CustomThrottlerGuard`). Apply `@AuthThrottle(...)` on every IAM endpoint. Use `HashingService`, `PepperService`, `RedisKeyHasherService`, and `EncryptionService`—never roll custom crypto or log raw tokens, OTPs, passwords, recovery codes, or plaintext emails.
- **Validation, errors, and i18n:** Throw `AppException` with `ErrorCode` and typed `I18nPath` keys; add every new i18n key to **both** `src/i18n/en/*.json` and `src/i18n/ar/*.json`.
- **OpenAPI & docs sync:** Run `npm run openapi:export` whenever routes, DTOs, status codes, or Swagger decorators change, and update affected files in `docs/architecture/` when architecture, modules, DB, auth, env vars, or workflows change.

## 5. Development Workflow

For every task:
1. Analyze the task and constraints.
2. Inspect relevant existing source files.
3. Read the applicable `docs/architecture/` documents.
4. Identify affected modules and exports.
5. Identify dependency impacts (ensure acyclic graph).
6. Identify database / migration impacts.
7. Identify security, CSRF, throttling, and audit implications.
8. Formulate an implementation plan.
9. Implement using existing patterns (`BaseRepository`, `TransactionService`, `AppException`, DTOs).
10. Write or update co-located unit tests (`*.spec.ts`) and integration/migration tests (`test/*.int-spec.ts`).
11. Run relevant validation commands (`npm run lint`, `npm run typecheck`, `npm run build`, `npm test`, `npm run check:deploy-config`, `npm run test:migrations`, `npm run test:integration`, `npm run openapi:export`).
12. Review the final diff and update documentation if architecture changed.

## 6. Final Report

Every completed task report must include:
- Implemented changes
- Files modified
- Modules affected
- Database / migration changes
- API / OpenAPI changes
- Tests executed and exact validation results
- Remaining issues or unverified areas
