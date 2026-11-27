# `nest-auth-starter` Engineering Conventions

## Stack & Toolchain
- **Runtime:** Node.js 24, TypeScript 6 (`"type": "module"`, `module: "nodenext"`, `moduleResolution: "nodenext"`, `strict: true`, `target: "ES2023"`).
- **HTTP:** NestJS v12 on `@nestjs/platform-fastify` (Fastify v5, `@fastify/cookie`, `@fastify/helmet`).
- **Persistence & State:** TypeORM + PostgreSQL (`synchronize: false`), `ioredis` + Lua scripts, BullMQ (`@nestjs/bullmq`), `@nestjs/schedule`, `nestjs-cls`.
- **Lint & Test:** `oxlint --type-aware src/ test/` (no ESLint), Vitest v4 (`vitest.config.ts`, `vitest.config.integration.ts`, `vitest.config.migrations.ts`, `vitest.config.e2e.ts`) with `unplugin-swc`.

## Path Aliases (`tsconfig.json`)
- `@common/*` -> `./src/common/*`
- `@config/*` -> `./src/config/*`
- `@infrastructure/*` -> `./src/infrastructure/*`
- `@modules/*` -> `./src/modules/*`
- `@i18n/*` -> `./src/i18n/*`

Always append `.js` to relative and aliased TypeScript imports so compiled ESM output in `dist/` resolves cleanly.

## Request Lifecycle Order (`src/main.ts`, `src/app.module.ts` & `src/common/common.module.ts`)
1. `fastifyCookie` (parses signed/unsigned cookies before subsequent hooks)
2. `installRequestContextHook` (`src/common/http/request-context.hook.ts` — initializes `nestjs-cls` request context & `requestId` before guards)
3. `fastifyHelmet` (strict JSON API CSP: `defaultSrc: ["'none'"]`, `frameAncestors: ["'none'"]`)
4. `installAuthNoStoreHook` (`src/common/http/auth-no-store.hook.ts` — sets `Cache-Control: no-store` by default and forces `no-store` on `/api/v1/(auth|sessions|users|admin)`)
5. Global `APP_GUARD`s (`src/app.module.ts`): `CookieCsrfGuard` -> `AccessTokenGuard` -> `CustomThrottlerGuard`
6. Controller/route guards: `RolesGuard` with `@Roles([SystemRoleEnum.ADMIN, SystemRoleEnum.SUPER_ADMIN])` (`src/common/decorators/roles.decorator.ts`) or `@AdminController('<prefix>')` (`src/modules/iam/admin/decorators/admin-controller.decorator.ts`)
7. Global `APP_PIPE` (`CustomValidationPipe`), Interceptors (`RequestIdInterceptor`, `ResponseInterceptor`), Route Handler, Global `APP_FILTER` (`AllExceptionFilter`)

## Security & Crypto Rules
- Password hashing: `HashingService` (Argon2id with concurrency semaphore); never compare raw password hashes manually.
- Secret/token/identifier HMACs: `PepperService` (`src/infrastructure/crypto/services/pepper.service.ts`) with explicit `HashPurpose` separation and versioned peppers (`hash`, `verify`, `hashForAllVersions`, `hashPairsForAllVersions`).
- Never log raw JWTs, cookies, OTPs, recovery codes, passwords, or plaintext emails via `AppLogger`.

## Vitest Integration Testing Pitfalls
- **Dynamic `AppModule` import:** When an HTTP integration test mutates env vars in `beforeAll` (e.g., OAuth/feature flags), dynamically `await import('../src/app.module.js')` inside `beforeAll` so `ConfigModule` evaluates after env setup.
- **Sequential DB execution:** `vitest.config.integration.ts` sets `fileParallelism: false` because suites share `_integration_test` databases and Redis `/15`. Preserve `fileParallelism: false`.
- **Bootstrap env defaults:** `test/integration/setup.ts` sets `COOKIE_SECURE=true` and `COOKIE_NAME=integration_refresh`; `scripts/export-openapi.mjs` uses deterministic env stubs for `npm run openapi:export`. Update both when adding required boot env vars.
- **Deployment opt-out guard:** `npm run check:deploy-config` (`src/config/checks/deployment-opt-out-check.spec.ts`) rejects `ALLOW_INSECURE_INTERNAL_NETWORK=true` in production env/deploy files.
