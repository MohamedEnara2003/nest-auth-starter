# `nest-auth-starter` Engineering Conventions

## Stack & Toolchain
- **Runtime:** Node.js 24, TypeScript (`module: "nodenext"`, `moduleResolution: "nodenext"`, `strict: true`, `target: "ES2023"`).
- **HTTP:** NestJS v12 on `@nestjs/platform-fastify` (Fastify v5, `@fastify/cookie`, `@fastify/helmet`).
- **Persistence & State:** TypeORM + PostgreSQL (`synchronize: false` in production), `ioredis` + Lua scripts, BullMQ (`@nestjs/bullmq`), `@nestjs/schedule`.
- **Lint & Test:** `oxlint --type-aware src/ test/` (no ESLint), Vitest (`vitest.config.ts`, `vitest.config.integration.ts`, `vitest.config.migrations.ts`, `vitest.config.e2e.ts`) with `unplugin-swc`.

## Path Aliases (`tsconfig.json`)
- `@common/*` -> `./src/common/*`
- `@config/*` -> `./src/config/*`
- `@infrastructure/*` -> `./src/infrastructure/*`
- `@modules/*` -> `./src/modules/*`
- `@i18n/*` -> `./src/i18n/*`

Always append `.js` to relative and aliased TypeScript imports so compiled ESM in `dist/` resolves cleanly.

## Request Lifecycle Order (`src/main.ts` & `src/app.module.ts`)
1. `fastifyCookie` (parses signed/unsigned cookies before subsequent hooks)
2. `fastifyHelmet` (strict JSON API CSP: `defaultSrc: ['none']`, `frameAncestors: ['none']`)
3. Custom Fastify hooks (`installAuthNoStoreHook`, etc.)
4. Global `APP_GUARD`s: `CookieCsrfGuard` -> `AccessTokenGuard` -> `CustomThrottlerGuard`
5. Route guards (`RolesGuard` with `@Roles(SystemRoleEnum.ADMIN, SystemRoleEnum.SUPER_ADMIN)`)
6. Pipes, Interceptors (`RequestIdInterceptor`, `ResponseInterceptor`), Route Handler, `AllExceptionFilter`

## Security & Crypto Rules
- Password hashing: `HashingService` (Argon2id with concurrency semaphore); never compare raw hashes manually.
- Secret/token/identifier HMACs: `PepperService` with explicit `HashPurpose` separation and versioned peppers (`hash`, `verify`, `hashForAllVersions`).
- Never log raw JWTs, cookies, OTPs, recovery codes, passwords, or plaintext emails via `AppLogger`.

## Vitest Integration Testing Pitfalls
- **Dynamic `AppModule` import:** When an HTTP integration test sets env vars in `beforeAll` (e.g., OAuth/feature flags), dynamically `await import('../src/app.module.js')` inside `beforeAll` so `ConfigModule.forRoot` evaluates after env setup.
- **Sequential DB execution:** `vitest.config.integration.ts` sets `fileParallelism: false` because suites share `_integration_test`. Preserve `fileParallelism: false`.
- **Test cookies:** `test/integration/setup.ts` sets `COOKIE_SECURE=true` and `COOKIE_NAME=integration_refresh`; match those names in HTTP cookie assertions.
- **Deployment opt-out guard:** `npm run check:deploy-config` rejects `ALLOW_INSECURE_INTERNAL_NETWORK=true` in production env/deploy files.
