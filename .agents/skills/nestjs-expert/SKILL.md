---
name: nestjs-expert
description: >-
  Diagnoses and resolves NestJS dependency injection errors, circular
  dependencies, guard/pipe/interceptor/filter lifecycle bugs, TypeORM
  connection/repository issues, and test module failures. Use when debugging
  NestJS runtime errors, DI resolution failures, or complex module wiring.
---

# NestJS Troubleshooting & Diagnostics

Follow this procedure when diagnosing NestJS dependency injection failures, circular imports, enhancer execution-order bugs, database/ORM wiring errors, or failing `@nestjs/testing` suites. Load [detailed-guide.md](./references/detailed-guide.md) for specific error signatures and proven fixes.

## Diagnostic Workflow

1. **Inspect project configuration first:**
   - Read `package.json`, `tsconfig.json`, `nest-cli.json`, `src/main.ts`, and `src/app.module.ts` to identify the NestJS version, HTTP adapter (`@nestjs/platform-fastify` vs `@nestjs/platform-express`), module system (`nodenext` ESM vs CommonJS), test runner (Vitest vs Jest), ORM, and auth stack.
   - Avoid starting long-running watch processes for diagnostics; use one-shot build, lint, and test runs.

2. **Classify and isolate the root cause:**
   - Use the decision tree below to pinpoint whether the failure originates in module/provider registration, circular imports, request lifecycle ordering, ORM metadata, or test container setup.
   - Read the relevant section of [detailed-guide.md](./references/detailed-guide.md) for the exact error pattern.

3. **Apply the minimal architectural fix:**
   - Prefer structural fixes (exporting providers cleanly, extracting shared contracts to break cycles, registering enhancers via `APP_*` DI tokens) over workarounds like `forwardRef()`.
   - Match the repository's existing conventions (import extensions, custom exceptions, logger, and guard/pipe setup).

---

## Troubleshooting Decision Tree

```text
What symptom are you seeing?
├─ "Nest can't resolve dependencies of X (?, ...)"
│   ├─ "?" at constructor index N → Check parameter N's class/token
│   ├─ Provider in same module?   → Add to @Module({ providers: [...] }) & verify @Injectable()
│   ├─ Provider in another module? → Export from source module AND import that module
│   ├─ TypeORM repository?        → Register entity in TypeOrmModule.forFeature([Entity])
│   └─ Undefined token at runtime? → Barrel (index.ts) or circular import; import directly
│
├─ "Circular dependency detected"
│   ├─ Module ↔ Module cycle      → Extract shared types/events/providers into a leaf/common module
│   └─ Service ↔ Service cycle    → Split shared responsibility into a third service (use forwardRef() only as last resort on BOTH sides)
│
├─ Guard / Pipe / Interceptor / Filter not behaving as expected
│   ├─ Runs in unexpected order?  → Lifecycle is: Platform Hooks/Middleware → Guards → Interceptors (before) → Pipes → Handler → Interceptors (after) → Filters
│   ├─ DI is undefined inside it? → Switch from app.useGlobal*(new X()) to { provide: APP_*, useClass/useExisting: X }
│   └─ Cannot override in tests?  → Register APP_GUARD/APP_PIPE with useExisting + standalone provider, then .overrideProvider(X)
│
└─ Test module fails to compile or connect
    ├─ Unit test                  → Mock direct provider dependencies (vi.fn() / jest.fn() or getRepositoryToken(Entity))
    └─ Integration / E2E test     → Ensure env vars load before AppModule import, await app.init() (plus fastify.ready() on Fastify), and await app.close() in afterAll
```

---

## Validation

Verify every fix in strict order using the scripts defined in `package.json`:

1. **Compile & typecheck:**
   ```bash
   npm run build
   ```
2. **Lint:**
   ```bash
   npm run lint
   ```
3. **Unit tests:**
   ```bash
   npm test
   ```
4. **Integration & E2E tests (when HTTP, DB, or module wiring changed):**
   Run the repository's configured integration/e2e suites (e.g., `npm run test:integration`, `npm run test:e2e`).
