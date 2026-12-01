# 05: Module Development Guide

## Contents
- [Step-by-step guide to adding a feature module](#step-by-step-guide-to-adding-a-feature-module)
- [Worked example from the codebase (`SessionsModule`)](#worked-example-from-the-codebase-sessionsmodule)
- [Recommended module template](#recommended-module-template)

## Step-by-step guide to adding a feature module

1. **Define the module responsibility:** Keep one cohesive domain capability per module (e.g., `projects`, `billing`, `webhooks`). Place standalone business modules under `src/modules/<feature>/`, or IAM extensions under `src/modules/iam/<subfeature>/`.
2. **Define module boundaries:** Decide what is public (`exports`, typically `<Feature>Service`) and what stays internal (controllers, repositories, helper services). Verify zero circular imports against [04-module-boundaries-and-dependencies.md](04-module-boundaries-and-dependencies.md).
3. **Define domain data:** Model enums in `enums/*.enum.ts` and internal contracts in `interfaces/*.interface.ts`.
4. **Create entities if required:** Extend `AbstractEntity` (or `AbstractCreatedEntity` for append-only tables) from `@infrastructure/database/data-access/abstract.entity.js`. Author a PostgreSQL migration and update `test/migrations.migration.int-spec.ts` (see [06-database-architecture.md](06-database-architecture.md)).
5. **Create DTOs:** Put request/response DTOs in `dtos/*.dto.ts`. Use `@Field` decorators (`@common/decorators/validations/field.decorator.js`) or `class-validator` + `class-transformer`, and `@ApiProperty` for Swagger.
6. **Implement persistence:** Create `repositories/<name>.repository.ts` extending `BaseRepository<Entity>`. Accept `entityManager?: EntityManager` on all query/write methods so callers can compose transactions.
7. **Implement business logic:** Create `<feature>.service.ts` (and focused `services/*.service.ts` if needed). Wrap multi-step writes in `TransactionService.runInTransaction(...)` and schedule Redis/mail/event side effects via `TransactionService.afterCommit(entityManager, cb)`. Throw `AppException` with `ErrorCode` and typed `I18nPath` keys.
8. **Implement controller:** Create `<feature>.controller.ts`. Apply `@ApiTags`, `@ApiBearerAuth(SWAGGER_BEARER_AUTH)` (or `@Public()`), `@AuthThrottle(...)`, `@ResponseMessage('response.<domain>.<key>')`, and `@ApiWrappedResponse` / `@ApiStandardErrorResponse`. Add all new i18n keys to **both** `src/i18n/en/*.json` and `src/i18n/ar/*.json`.
9. **Register dependencies:** Wire `TypeOrmModule.forFeature([...])`, `DatabaseModule`, and required exported services in `<feature>.module.ts`. Import `<Feature>Module` in `AppModule` (or `IamModule`).
10. **Add validation:** Verify DTOs with `CustomValidationPipe` rules (`whitelist`, `forbidNonWhitelisted`, `transform`, `enableImplicitConversion`).
11. **Add authorization:** Default routes are protected by `AccessTokenGuard`. Add `@Roles([...])` + `@UseGuards(RolesGuard)` or `@AdminController('<prefix>')` for admin-only routes, and ownership checks (`userId = user.userId`) in services/repositories for user-owned resources.
12. **Add tests:** Add co-located `*.spec.ts` unit tests and `test/<feature>.int-spec.ts` integration tests (following `test/sessions-ownership.int-spec.ts`).
13. **Update API documentation and architecture docs:** Run `npm run openapi:export` to update `openapi.json`, and update [03](03-module-structure.md), [04](04-module-boundaries-and-dependencies.md), and [diagrams/module-dependency-map.md](diagrams/module-dependency-map.md).

## Worked example from the codebase (`SessionsModule`)

`SessionsModule` ([sessions.module.ts](../../src/modules/iam/sessions/sessions.module.ts)) demonstrates the exact starter pattern:

1. **Entity:** `UserSessionEntity` ([user-session.entity.ts](../../src/modules/iam/sessions/entities/user-session.entity.ts)) extends `AbstractEntity`, declares explicit `@Index` and `@Check` metadata matching migrations.
2. **Repository:** `SessionRepository` ([session.repository.ts](../../src/modules/iam/sessions/repositories/session.repository.ts)) extends `BaseRepository<UserSessionEntity>` and forwards `entityManager` to `this.getRepo(entityManager)`.
3. **Services:**
   - `SessionsService` ([sessions.service.ts](../../src/modules/iam/sessions/sessions.service.ts)) — exported public facade (`listActiveForUser`, `revokeByIdForUser`, `revokeAllForUser`, etc.).
   - `SessionRevocationWriter` — internal helper coordinating Redis `AuthStateService.markRevoked` calls.
   - `SessionMaintenanceService` — internal `@Cron` cleanup/reconciliation service using Redis locks.
4. **Controller:** `SessionsController` ([sessions.controller.ts](../../src/modules/iam/sessions/sessions.controller.ts)) uses `@Controller('sessions')`, `@ApiBearerAuth(SWAGGER_BEARER_AUTH)`, `@AuthThrottle('authSessionsIp')`, `@ResponseMessage('response.sessions.listRetrieved')`, `@CurrentUser()`, and `ParseUUIDPipe` on `:id`.
5. **Module:** Imports `TypeOrmModule.forFeature([UserSessionEntity])`, `RedisModule`, `DatabaseModule`, `AuthAuditModule`; exports **only** `SessionsService`.

## Recommended module template

```text
src/modules/<feature>/
├── <feature>.module.ts
├── <feature>.controller.ts
├── <feature>.controller.spec.ts
├── <feature>.service.ts
├── <feature>.service.spec.ts
├── dtos/
│   ├── create-<feature>.dto.ts
│   └── <feature>-response.dto.ts
├── entities/
│   └── <feature>.entity.ts
└── repositories/
    └── <feature>.repository.ts
```

```ts
// src/modules/<feature>/<feature>.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DatabaseModule } from '@infrastructure/database/database.module.js';
import { FeatureEntity } from './entities/feature.entity.js';
import { FeatureController } from './feature.controller.js';
import { FeatureService } from './feature.service.js';
import { FeatureRepository } from './repositories/feature.repository.js';

@Module({
  imports: [TypeOrmModule.forFeature([FeatureEntity]), DatabaseModule],
  controllers: [FeatureController],
  providers: [FeatureService, FeatureRepository],
  exports: [FeatureService],
})
export class FeatureModule {}
```

**When to update this doc:** Whenever the standard module pattern, base repository, transaction API, or controller decorator conventions change.
