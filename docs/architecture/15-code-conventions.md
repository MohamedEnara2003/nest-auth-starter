# 15: Code Conventions

## Contents
- [File and folder naming](#file-and-folder-naming)
- [TypeScript and ESM conventions](#typescript-and-esm-conventions)
- [Class, DTO, entity, service, and repository conventions](#class-dto-entity-service-and-repository-conventions)
- [Dependency injection and error handling](#dependency-injection-and-error-handling)
- [Patterns to prefer vs avoid](#patterns-to-prefer-vs-avoid)

## File and folder naming

Observed across `src/` and `test/`:
- **Directories:** `kebab-case` (`auth-audit/`, `data-access/`, `redis/`).
- **Files:** `kebab-case` with role suffix:
  - `*.module.ts`, `*.controller.ts`, `*.service.ts`, `*.repository.ts`, `*.entity.ts`, `*.dto.ts`, `*-response.dto.ts`, `*.enum.ts`, `*.interface.ts`, `*.constants.ts`, `*.guard.ts`, `*.decorator.ts`, `*.pipe.ts`, `*.filter.ts`, `*.interceptor.ts`, `*.helper.ts`, `*.util.ts`, `*.hook.ts`, `*.lua`.
  - Unit tests: co-located `*.spec.ts`.
  - Integration / migration / E2E tests: `test/*.int-spec.ts`, `test/*.migration.int-spec.ts`, `test/*.e2e-spec.ts`.

## TypeScript and ESM conventions

- **Module system:** `"type": "module"`, `module: "nodenext"`, `moduleResolution: "nodenext"`, `target: "ES2023"`, `strict: true`.
- **`.js` extensions are mandatory** on all relative and path-aliased TypeScript imports:
  ```ts
  import { AppException } from '@common/exceptions/app.exception.js';
  ```
- **Path aliases (`tsconfig.json`):** `@common/*`, `@config/*`, `@infrastructure/*`, `@modules/*`, `@i18n/*`.
- **Fastify types only:** Always use `FastifyRequest` and `FastifyReply` from `'fastify'`; never import Express types.
- **Formatting & linting:** Prettier + `oxlint --type-aware src/ test/` (configured in `.oxlintrc.json` and `.prettierrc`).

## Class, DTO, entity, service, and repository conventions

- **Classes:** `PascalCase` (`SessionsController`, `UserSessionEntity`, `SessionResponseDto`).
- **Constants & enums:** `UPPER_SNAKE_CASE` constants and enum keys (`ErrorCode.AUTH_TOKEN_INVALID`, `SystemRoleEnum.SUPER_ADMIN`); `snake_case` DB string enum values (`'super_admin'`, `'logout_all'`).
- **DTOs:** Class-based with `@Field` / `class-validator` / `class-transformer` decorators and `@ApiProperty`. Response DTOs live in `*-response.dto.ts` with explicit `static from(...)` or mapper construction so internal entity fields never leak.
- **Entities:** Extend `AbstractEntity` or `AbstractCreatedEntity`, declare explicit `@Entity({ name })` and `@Column({ name })` in `snake_case`, and declare `@Index` / `@Check` matching migrations.
- **Repositories:** Extend `BaseRepository<T>` and accept `entityManager?: EntityManager` on every method, delegating to `this.getRepo(entityManager)`.
- **Services:** Keep controllers thin; split large domains into focused services under `services/` with a thin facade `<module>.service.ts` when needed (see `AuthModule`, `UsersModule`, `SessionsModule`).

## Dependency injection and error handling

- **Constructor injection:** Standard NestJS `constructor(private readonly dep: Dep)`. Use `@Inject(SYMBOL)` for Symbol tokens (`REDIS_CLIENT`, `CAPTCHA_VERIFIER`, `MAIL_PROVIDER`, `AUTH_CLAIMS_CONTRIBUTOR`) and `@Optional()` for optional extension seams.
- **Errors:** Throw `AppException` with `ErrorCode` and `I18nPath` keys; never throw raw `Error` for expected client/domain failures.

## Patterns to prefer vs avoid

| Prefer | Avoid |
|---|---|
| Direct `.js` imports of specific files | Creating `index.ts` barrel files |
| Passing `EntityManager` down from `TransactionService.runInTransaction` | Nesting `runInTransaction` or opening a second connection |
| `TransactionService.afterCommit(manager, cb)` for Redis/mail/audit | Running external side effects before DB commit |
| `AppException` + `ErrorCode` + bilingual `en`/`ar` i18n keys | Hardcoded English strings or raw `BadRequestException` |
| `oxlint`-clean explicit types | `any` or unvalidated `process.env` reads outside `src/config/` |

**When to update this doc:** Whenever TypeScript config, linter rules, naming conventions, or base patterns change.
