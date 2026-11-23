---
name: nestjs-auth-feature
description: >-
  Use this skill when building, refactoring, or debugging NestJS 12 + Fastify v5
  modules, controllers, services, guards, DTOs, exceptions, or tests in
  nest-auth-starter. Enforces repo-specific ESM nodenext imports, Fastify hook
  and APP_GUARD invariants, bilingual en/ar i18n, and the Vitest/oxlint gate.
---

# NestJS Feature Workflow (`nest-auth-starter`)

Follow this procedure when adding or modifying backend features in this repository. For detailed repo conventions and common test pitfalls, read [conventions.md](./references/conventions.md).

## Steps

1. **Locate the right layer and keep the module graph acyclic:**
   - Place domain logic in `src/modules/<feature>/`, shared cross-cutting primitives in `src/common/`, and external adapters in `src/infrastructure/`.
   - Never add circular imports between feature modules; share contracts via `src/common/` or domain events when decoupling is needed.
   - Never create barrel files (`index.ts`) for modules or providers.

2. **Follow ESM `nodenext` and path-alias imports:**
   - Always include explicit `.js` extensions on relative and alias imports (e.g., `import { AppException } from '@common/exceptions/app.exception.js';`).
   - Use configured aliases from `tsconfig.json`: `@common/*`, `@config/*`, `@infrastructure/*`, `@modules/*`, `@i18n/*`.

3. **Respect Fastify v5 and global `APP_GUARD` ordering:**
   - `AppModule` registers exactly three global `APP_GUARD`s in order: `CookieCsrfGuard`, `AccessTokenGuard`, `CustomThrottlerGuard`. Do not alter this array without updating `test/auth-http.int-spec.ts`.
   - Use Fastify hooks registered in `src/main.ts` (and mirrored in HTTP test bootstraps) for pre-guard request setup; apply `Cache-Control: no-store` via `src/common/utils/auth-no-store.hook.ts` for sensitive route prefixes.
   - Never use Express types (`Request`/`Response`); use `FastifyRequest` / `FastifyReply`.

4. **Implement DTOs, responses, exceptions, and bilingual i18n:**
   - Use class DTOs with `class-validator` / `class-transformer` decorators and Swagger decorators.
   - Throw `AppException` with an `ErrorCode` enum value and an i18n key; add every new `error.*`, `response.*`, or `validation.*` key to **both** `src/i18n/en/*.json` and `src/i18n/ar/*.json` with zero orphaned or missing keys.
   - Annotate handlers with `@ResponseMessage('response.<domain>.<key>')` and return plain data, `Paginated<T>`, or `CursorPaginated<T>` for `ResponseInterceptor`.
   - Update `src/config/env.schema.ts`, `.env.example`, and `.env.test` whenever adding environment variables (never add `ALLOW_INSECURE_INTERNAL_NETWORK=true` to production configs).

5. **Enforce transaction and security boundaries:**
   - Wrap multi-step DB mutations in `TransactionService.runInTransaction(async (entityManager) => ...)` and pass `entityManager` down to repositories — never nest `runInTransaction`.
   - Perform Redis fencing, cookie mutations, and mail enqueueing **after** the DB transaction commits.
   - Emit structured security/auth logs via `AppLogger` without raw secrets, tokens, or plaintext emails.

6. **Add tests and run the verification gate:**
   - Add co-located Vitest unit tests (`*.spec.ts`) and integration tests (`test/*.int-spec.ts`) where DB/HTTP behavior changes.
   - Run the gate before finishing:
     ```bash
     npm run build && npm run lint && npm test && npm run check:deploy-config
     ```
   - When DB, HTTP, or migration code changed, also run:
     ```bash
     npm run test:integration && npm run test:migrations
     ```
