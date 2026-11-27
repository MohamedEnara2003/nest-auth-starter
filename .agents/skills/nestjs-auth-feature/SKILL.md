---
name: nestjs-auth-feature
description: >-
  Builds, refactors, and debugs NestJS 12 + Fastify v5 modules, controllers,
  services, guards, DTOs, exceptions, OpenAPI contracts, and Vitest suites in
  nest-auth-starter. Use when implementing or modifying backend features, HTTP
  endpoints, i18n keys, or security/session flows in nest-auth-starter.
---

# NestJS Feature Workflow (`nest-auth-starter`)

Follow this procedure when adding or modifying backend features in `nest-auth-starter`. Read [conventions.md](./references/conventions.md) for stack details, request lifecycle ordering, and Vitest integration testing invariants.

## Steps

1. **Locate the right layer and keep the module graph acyclic:**
   - Place IAM bounded sub-modules (`auth`, `users`, `sessions`, `totp`, `oauth`, `otp`, `credentials`, `audit`, `admin`) under `src/modules/iam/<subfeature>/` (wired into `src/modules/iam/iam.module.ts`), standalone domain modules under `src/modules/<feature>/` (e.g., `src/modules/health/health.module.ts`), cross-cutting primitives in `src/common/`, and external adapters in `src/infrastructure/`.
   - Never introduce circular imports between feature modules; share contracts via `src/common/` or domain events.
   - Never create new barrel files (`index.ts`) for modules or providers.

2. **Follow ESM `nodenext` and path-alias imports:**
   - Always include explicit `.js` extensions on relative and aliased TypeScript imports (e.g., `import { AppException } from '@common/exceptions/app.exception.js';`).
   - Use configured aliases from `tsconfig.json`: `@common/*`, `@config/*`, `@infrastructure/*`, `@modules/*`, `@i18n/*`.

3. **Respect Fastify v5 hooks and global `APP_GUARD` ordering:**
   - `src/app.module.ts` registers exactly three global `APP_GUARD`s in order: `CookieCsrfGuard`, `AccessTokenGuard`, `CustomThrottlerGuard`. Do not alter this array without updating `test/auth-http.int-spec.ts`.
   - Mirror `src/main.ts` Fastify setup in custom HTTP test bootstraps (`fastifyCookie` -> `installRequestContextHook` via `src/common/http/request-context.hook.ts` -> `fastifyHelmet` -> `installAuthNoStoreHook` via `src/common/http/auth-no-store.hook.ts`).
   - Never use Express types (`Request` / `Response`); always type HTTP handlers and hooks with `FastifyRequest` and `FastifyReply`.

4. **Implement DTOs, OpenAPI envelopes, exceptions, and bilingual i18n:**
   - Use class DTOs with `class-validator` / `class-transformer` decorators and document endpoints with `@ApiWrappedResponse`, `@ApiStandardErrorResponse`, `@ApiOriginCsrfHeader` (`src/common/swagger/api-envelope.decorator.ts`), and `@AuthThrottle` (`src/common/decorators/auth-throttle.decorator.ts`).
   - Throw `AppException` (`src/common/exceptions/app.exception.ts`) with an `ErrorCode` enum value and a typed `I18nPath` key; add every new `common.*`, `error.*`, `mail.*`, `response.*`, or `validation.*` key to **both** `src/i18n/en/*.json` and `src/i18n/ar/*.json` (enforced by `src/common/i18n/i18n.module.spec.ts`).
   - Annotate handlers with `@ResponseMessage('response.<domain>.<key>')` and return plain DTO data, `Paginated<T>`, `ResponseMessageResult<T>`, or `StreamableFile` (`src/common/types/response.model.ts`) for `ResponseInterceptor`.
   - When adding environment variables, update `src/config/env.schema.ts`, `.env.example`, `.env.test`, and (if required at boot) `test/integration/setup.ts` and `scripts/export-openapi.mjs`. Never set `ALLOW_INSECURE_INTERNAL_NETWORK=true` in production configs.

5. **Enforce transaction and security boundaries:**
   - Wrap multi-step DB mutations in `TransactionService.runInTransaction(async (entityManager) => ...)` (`src/infrastructure/database/transaction.service.ts`) and pass `entityManager` down to repositories — never nest `runInTransaction`.
   - Schedule Redis fencing, cookie mutations, and mail enqueueing **after** commit (or register callbacks via `TransactionService.afterCommit(entityManager, cb)` / `afterExit(entityManager, cb)`).
   - Emit structured security/auth logs via `AppLogger` without raw secrets, tokens, OTPs, recovery codes, passwords, or plaintext emails.

## Validation

Add co-located Vitest unit tests (`*.spec.ts`) and integration tests (`test/*.int-spec.ts`) for behavioral changes, then run:

1. **Core build, lint, unit & deploy-config gate:**
   ```bash
   npm run build && npm run lint && npm test && npm run check:deploy-config
   ```
2. **OpenAPI contract export (whenever routes, DTOs, status codes, or Swagger decorators changed):**
   ```bash
   npm run openapi:export
   ```
3. **Database & HTTP integration gate (whenever DB, repository, migration, or HTTP behavior changed):**
   ```bash
   npm run test:integration && npm run test:migrations
   ```
