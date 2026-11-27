---
name: nestjs-best-practices
description: >-
  Provides production NestJS framework patterns, architecture conventions, and
  API reference guides across controllers, DI providers, modules, middleware,
  pipes, guards, interceptors, exception filters, testing, TypeORM/Prisma/Mongoose,
  BullMQ queues, OpenAPI, security, and project structure. Use when looking up
  general NestJS building blocks, decorators, or framework best practices.
---

# NestJS — Framework Patterns & Reference Suite

Follow this guide when implementing, refactoring, or reviewing NestJS framework building blocks. Load only the relevant topic file from `./references/` on demand.

## Skill File Map

| Topic | Reference File |
|---|---|
| CLI setup, `NestFactory`, platforms (Express/Fastify), bootstrap | [01-first-steps.md](./references/01-first-steps.md) |
| Controllers, routing, decorators, DTOs, async handlers | [02-controllers.md](./references/02-controllers.md) |
| Providers, services, DI, constructor injection | [03-providers.md](./references/03-providers.md) |
| Modules, feature modules, `AppModule`, shared modules | [04-modules.md](./references/04-modules.md) |
| Middleware, `MiddlewareConsumer`, functional middleware | [05-middleware.md](./references/05-middleware.md) |
| Exception filters, `HttpException`, `APP_FILTER` | [06-exception-filters.md](./references/06-exception-filters.md) |
| Pipes, `ValidationPipe`, Zod, `class-validator`, `APP_PIPE` | [07-pipes.md](./references/07-pipes.md) |
| Guards, `AuthGuard`, `RolesGuard`, `Reflector`, `APP_GUARD` | [08-guards.md](./references/08-guards.md) |
| Interceptors, `NestInterceptor`, logging, RxJS | [09-interceptors.md](./references/09-interceptors.md) |
| Custom decorators, `createParamDecorator`, `applyDecorators` | [10-custom-decorators.md](./references/10-custom-decorators.md) |
| Custom providers, dynamic modules, injection scopes, lifecycle | [11-fundamentals.md](./references/11-fundamentals.md) |
| Unit, integration & e2e testing, mocking, `Test.createTestingModule` | [12-testing.md](./references/12-testing.md) |
| `ConfigService`, TypeORM, Sequelize, Mongoose, caching, HTTP client | [13-techniques.md](./references/13-techniques.md) |
| Security, CORS, RBAC, GraphQL, Swagger, Microservices, Docker, Prisma | [14-advanced.md](./references/14-advanced.md) |
| Project structure architecture (CLI, feature-based, DDD, layered, monorepo) | [15-project-structure.md](./references/15-project-structure.md) |
| Queues, BullMQ (`WorkerHost`), producers, job options, worker/queue events | [16-queues.md](./references/16-queues.md) |

---

## Core Conventions

Follow these defaults unless a repository-specific skill overrides them:

### 1. Always Use Classes for DTOs (Never Interfaces)
TypeScript interfaces are erased at runtime. Nest pipes require runtime metatypes to validate and transform payloads.

```typescript
// Bad — interface erased at runtime, pipes cannot validate
interface CreateCatDto {
  name: string;
  age: number;
}

// Good — class survives compilation and works with ValidationPipe
export class CreateCatDto {
  name: string;
  age: number;
}
```

### 2. Always Use Constructor Injection
Property injection hides dependencies; constructor injection keeps provider contracts explicit and testable.

```typescript
@Injectable()
export class CatsService {
  constructor(
    private readonly catsRepository: CatsRepository,
    private readonly configService: ConfigService,
  ) {}
}
```

### 3. Keep Singleton Scope as the Default
Request-scoped providers propagate up the injection chain and add per-request instantiation overhead. Prefer `Scope.DEFAULT` and request context storage (`nestjs-cls` / `AsyncLocalStorage`) unless true per-request provider instances are required.

### 4. Always Call `enableShutdownHooks()` in `main.ts`
Required so `SIGTERM` / `SIGINT` triggers `OnModuleDestroy` and `OnApplicationShutdown` lifecycle hooks cleanly.

```typescript
async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3000);
}
void bootstrap();
```

### 5. Never Use Barrel Files (`index.ts`) for Module or Provider Classes
Barrel re-exports frequently introduce circular import cycles in Nest's metadata and DI scanner. Import controllers, services, and modules directly from their source files (including `.js` extensions in `nodenext` ESM projects).

### 6. Register Global Enhancers via DI Tokens (`APP_PIPE`, `APP_GUARD`, `APP_FILTER`, `APP_INTERCEPTOR`)
Registering global pipes, guards, filters, and interceptors in a `@Module` via Nest DI tokens (rather than `new ...()` in `main.ts`) enables constructor dependency injection and test overrides (`useExisting` + `overrideProvider`).

```typescript
@Module({
  providers: [
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class CommonModule {}
```

### 7. Keep `main.ts` Focused on Transport & Platform Bootstrap
Keep `main.ts` limited to HTTP adapter creation (`Express` or `FastifyAdapter`), transport-level plugins/hooks (cookies, security headers, CORS), logger attachment, `enableShutdownHooks()`, and `app.listen(...)`.

---

## Architecture Decision Tree

```text
Need to validate or transform input data?
├─ Yes → Incoming request boundary?
│   ├─ Yes → PIPE
│   └─ No  → INTERCEPTOR (output serialization / envelope)
└─ No
   ├─ Need to authenticate or authorize a request?
   │   └─ Yes → GUARD (has ExecutionContext + Reflector metadata)
   ├─ Need cross-cutting timing, logging, or response wrapping?
   │   └─ Yes → INTERCEPTOR
   ├─ Need centralized error mapping?
   │   └─ Yes → EXCEPTION FILTER
   ├─ Need pre-routing transport hooks (cookies, helmet, raw body)?
   │   └─ Yes → PLATFORM HOOK (Fastify) or MIDDLEWARE (Express)
   └─ Need to read custom request properties in a controller?
       └─ Yes → CUSTOM PARAM DECORATOR
```

**Request execution order:**
```text
Request → Platform Hooks / Middleware → Guards → Interceptors (before) → Pipes → Route Handler → Interceptors (after) → Response
                                                                      └─ (on throw) → Exception Filters → Error Response
```

---

## Common Pitfalls & Fixes

| Problem | Cause | Fix |
|---|---|---|
| `Cannot resolve dependencies of X (?)` | Provider missing from module `providers` or unexported | Register in `providers` and export from owning module |
| Circular dependency | Mutual module/service imports | Extract shared contract/module (prefer acyclic design over `forwardRef()`) |
| Validation not stripping unknown fields | Missing `whitelist: true` | Configure `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })` |
| Middleware lacks handler metadata | Middleware runs before route matching | Move route/role logic to a `CanActivate` Guard with `ExecutionContext` |
| DTO validation silently skipped | DTO declared as `interface` or `type` | Convert DTO to `class` with validation decorators |
| DI unavailable inside global filter/guard | Instantiated manually with `useGlobalFilters(new ...)` | Register via `APP_FILTER` / `APP_GUARD` provider token |
| `synchronize: true` altered production schema | Unsafe TypeORM config in production | Keep `synchronize: false` and apply explicit migrations |

---

## Project Structure

For directory layouts matched to project scale — from CLI defaults to feature-based, DDD, layered, and monorepo — read [15-project-structure.md](./references/15-project-structure.md). Match the repository's existing layout (`src/modules/...` vs `src/<feature>/`) and module resolution rules before scaffolding new files.

---

## Validation

After implementing or modifying NestJS modules, providers, or endpoints, verify in order:

1. **Compile & typecheck:** `npm run build`
2. **Lint:** `npm run lint`
3. **Unit tests:** `npm test`
4. **Integration / E2E tests:** Run the repository's configured integration and e2e scripts in `package.json` (e.g., `npm run test:integration`, `npm run test:e2e`).
