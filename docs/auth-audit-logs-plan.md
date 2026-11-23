# Admin Architecture & Auth Audit Module — Implementation Plan

**Project:** `nest-auth-starter`  
**Target Stack:** NestJS v12 (`@nestjs/platform-fastify`), Fastify v5, TypeORM + PostgreSQL, `ioredis`, BullMQ, `@nestjs/schedule`, `nestjs-cls`, `@nestjs/event-emitter`, Zod, `nestjs-i18n`, Vitest, `oxlint --type-aware`, Node.js 24 (ESM `nodenext`, TypeScript `6.0.2`)  
**Prerequisite:** Builds on the current schema through `1770000000005-AddOAuthUnlinkedSessionRevokeReason.ts`.

---

## 1. Overview & Goals

This plan specifies how to introduce a dedicated, modular **`Admin`** architectural layer into `nest-auth-starter` with **`Auth Audit`** as its first administrative submodule, while preserving the codebase's existing authentication, authorization, and planned write-side audit-logging architecture.

### Primary Goals
1. **Dedicated Administrative Layer (`AdminModule`):** Establish a central `AdminModule` that aggregates independent admin feature submodules (starting with `AdminAuthAuditModule`) so future administrative features (e.g., user administration, session administration, security configuration) can be added cleanly without creating a monolithic controller.
2. **Simple, Consistent Auth Audit Admin Endpoints:** Expose three straightforward endpoints under `/admin/auth-audit` (externally `/api/v1/admin/auth-audit` via `API_PREFIX`) for listing all records, retrieving a single record by ID, and deleting a record by ID — intentionally without pagination, filtering, or sorting (to be handled later by a standardized application-wide mechanism).
3. **Default Role-Based Protection Using Existing Conventions:** Reuse the existing `RolesGuard`, `@Roles(...)` decorator, and `SystemRoleEnum` (`ADMIN`, `SUPER_ADMIN`) without introducing a new permissions or ABAC system, applying protection consistently via a shared admin decorator strategy.
4. **Intact Write-Side Audit Architecture & Zero Circular Dependencies:** Keep all audit-writing concerns (`AuthAuditLogEntity`, `AuthAuditLogRepository`, `AuthAuditService`, `AuthAuditListener`, `AuditMetadataSanitizer`, `AuditContextEnricher`, `AuthAuditMaintenanceService`, `TransactionService` outbox hooks, and `RequestContextService`) isolated inside the leaf `AuditModule`, imported cleanly by feature modules for writing and by `AdminAuthAuditModule` for administrative reads/deletes.

---

## 2. Current State Analysis

Direct inspection of the repository confirms the following verified state:

### 2.1 Existing Modules & Absence of Implemented Audit / Admin Code
- **`src/` top-level directories:** `common/`, `config/`, `i18n/`, `infrastructure/`, `modules/`.
- **`src/modules/` feature modules (8 total):** `auth`, `credentials`, `health`, `oauth`, `otp`, `sessions`, `totp`, `users`.
- **Important finding:** Neither an `AuditModule` (`auth_audit_logs` entity/table/migration) nor an `AdminModule` exists in `src/` yet. Today, authentication and security events are emitted only as ephemeral structured logs via [AppLogger](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/logger/logger.service.ts) (`authEvent` / `securityEvent`). The previous revision of `docs/auth-audit-logs-plan.md` was an unimplemented design blueprint; **no live audit endpoints, database tables, or client contracts exist on disk yet**.
- **References in the repository:** A full scan across `src/`, `test/`, and `docs/` found zero runtime references to `/admin/audit-logs`, `/admin/auth-audit`, `AuditModule`, or `AdminModule` outside this planning document.

### 2.2 Root `AppModule` & Bootstrap Conventions
- [AppModule](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/app.module.ts) imports `ConfigModule`, `ScheduleModule.forRoot()`, `@Global()` `CommonModule`, infrastructure modules (`DatabaseModule`, `RedisModule`, `CustomThrottlerModule`, `CookieModule`, `CustomJwtModule`, `QueueModule`), and business modules (`HealthModule`, `UsersModule`, `AuthModule`, `OtpModule`, `SessionsModule`).
- `AppModule` registers **strictly three global `APP_GUARD` providers** in exact order:
  1. `CookieCsrfGuard`
  2. `AccessTokenGuard`
  3. `CustomThrottlerGuard`
  > [test/auth-http.int-spec.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/test/auth-http.int-spec.ts) explicitly verifies this global guard composition, and [phase-03-module-graph-infra-seams.md](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/docs/refactoring/phase-03-module-graph-infra-seams.md) explicitly marks `RolesGuard` as **opt-in**, not global.
- [main.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/main.ts) calls `app.setGlobalPrefix(API_PREFIX)` where `API_PREFIX = 'api/v1'` ([api.constants.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/constants/api.constants.ts)), registers `@fastify/cookie`, `@fastify/helmet` (strict CSP `default-src 'none'`), and [installAuthNoStoreHook](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/utils/auth-no-store.hook.ts).
- `installAuthNoStoreHook` currently matches `^/api/v1/(?:auth|sessions|users)(?:/|$)` and does **not** yet include `admin`.

### 2.3 Existing Authorization Guard, Decorator & Role Enum
- **Guard:** [RolesGuard](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/guards/roles.guard.ts) (named `RolesGuard`, plural — not `RoleGuard`). Injects only `Reflector` (`@nestjs/core`), reads metadata via `reflector.getAllAndOverride(Roles, [context.getHandler(), context.getClass()])`, allows requests when no `@Roles` metadata is set, throws `AppException.unauthorized()` (`401`) if `request.user` is missing, and throws `AppException.forbidden()` (`403`) if `request.user.role` is not in the required role list.
- **Decorator:** [Roles](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/decorators/roles.decorator.ts) created with `Reflector.createDecorator<SystemRoleEnum[] | SystemRoleEnum>()`.
  > **TypeScript signature note:** Because `Reflector.createDecorator` accepts a **single** argument typed as `SystemRoleEnum[] | SystemRoleEnum`, multiple roles must be passed as an array: `@Roles([SystemRoleEnum.ADMIN, SystemRoleEnum.SUPER_ADMIN])`.
- **Role Enum:** [SystemRoleEnum](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/enums/roles.enum.ts) defines `SUPER_ADMIN = 'super_admin'`, `ADMIN = 'admin'`, and `USER = 'user'`.
- **DI Registration:** `RolesGuard` is currently **not** listed in `CommonModule`'s `providers`/`exports`; it is used directly via `@UseGuards(RolesGuard)` (tested in [roles.guard.spec.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/guards/roles.guard.spec.ts) and [auth-http.int-spec.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/test/auth-http.int-spec.ts)).

### 2.4 Existing DTO, Validation, Response & Error Conventions
- **Validation Pipe:** [CommonModule](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/common.module.ts) registers `CustomValidationPipe` ([custom-validation.pipe.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/pipes/custom-validation.pipe.ts)) globally via `APP_PIPE` (`whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`, `enableImplicitConversion: true`), mapping failures to `AppException.validationFailed(...)` (`400 VALIDATION_FAILED`).
- **UUID Path Params:** Existing controllers (e.g., [SessionsController](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/modules/sessions/sessions.controller.ts)) validate `:id` path parameters with `@Param('id', new ParseUUIDPipe())`.
- **Response Envelope:** [ResponseInterceptor](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/interceptors/response.interceptor.ts) wraps all non-`204` responses in `ApiSuccessResponse<T>` ([response.model.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/types/response.model.ts)):
  ```json
  {
    "success": true,
    "statusCode": 200,
    "message": "...",
    "data": {},
    "timestamp": "...",
    "path": "/api/v1/...",
    "requestId": "..."
  }
  ```
  When a handler sets `@HttpCode(HttpStatus.NO_CONTENT)` (`204`), `ResponseInterceptor` returns `undefined` (empty response body), matching `DELETE /sessions/:id` in `SessionsController`. When a handler uses `@HttpCode(HttpStatus.OK)` + `@ResponseMessage(...)`, it returns the standard `ApiSuccessResponse<null>` envelope (matching `DELETE /users/me` in [UsersController](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/modules/users/users.controller.ts)).
- **Exception Handling & i18n:** [AllExceptionFilter](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/filters/all-exception.filter.ts) catches all exceptions and formats `AppException` ([app.exception.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/exceptions/app.exception.ts)) into `ApiErrorResponse` localized in `en` and `ar` (`src/i18n/{en,ar}/{common,error,mail,response,validation}.json`). `AppException.notFound()` maps directly to `404 RESOURCE_NOT_FOUND` (`error.notFound`).
- **Path Aliases & ESM:** [tsconfig.json](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/tsconfig.json) uses `module: "nodenext"` (explicit `.js` extensions on imports) and path aliases `@common/*`, `@config/*`, `@infrastructure/*`, `@modules/*`, `@i18n/*`.

### 2.5 What Changed From the Previous Plan
| Aspect | Previous Plan (`docs/auth-audit-logs-plan.md`) | Updated Plan (This Document) |
|---|---|---|
| Admin Layer Structure | Single `AdminAuditController` embedded inside `src/modules/audit/controllers/` | Dedicated `AdminModule` aggregating independent admin submodules, starting with `AdminAuthAuditModule` |
| Admin Routes | `GET /admin/audit-logs` (paginated, filtered, bounded date windows) | `GET /admin/auth-audit`, `GET /admin/auth-audit/:id`, `DELETE /admin/auth-audit/:id` (no pagination, filtering, or sorting yet) |
| Deletion Semantics | Strictly prohibited via HTTP; DB trigger blocked all non-prune `DELETE`s | Exposes `DELETE /admin/auth-audit/:id`; conflict with append-only DB triggers explicitly flagged in Section 12 |
| User Feed (`GET /users/me/security-events`) | Included in Stage 4 alongside admin feed | Out of scope for this admin architecture refactor (tracked separately in Section 12 & 14) |
| Write-Side Foundation | Full `AuthAuditLogEntity`, `AuthAuditService`, `AuthAuditListener`, `RequestContextService`, `TransactionService` hooks, retention cron | Preserved intact inside leaf `AuditModule` so login/logout/security audit recording remains decoupled and unbroken |

---

## 3. Target Architecture

The target architecture separates **core audit storage & event recording** (leaf `AuditModule`) from **administrative HTTP management** (`AdminModule` -> `AdminAuthAuditModule`). This guarantees:
- Auth/User/Session/TOTP modules write audit logs without ever depending on `AdminModule`.
- `AdminModule` acts purely as an administrative aggregator composing independent child admin modules.
- Future admin submodules (e.g., `AdminUsersModule`, `AdminSessionsModule`) drop into `src/modules/admin/modules/<name>/` and register in `AdminModule` with zero changes to sibling modules.

```mermaid
flowchart TD
  AppModule["AppModule\n(3 global APP_GUARDs: CookieCsrfGuard,\nAccessTokenGuard, CustomThrottlerGuard)"]

  AppModule --> AdminModule["AdminModule\n(Central Admin Aggregator — no monolithic controller)"]
  AppModule --> AuthModule["AuthModule\n(Login, Signup, Refresh, Password, OAuth)"]
  AppModule --> UsersModule["UsersModule\n(Users, UserSecurity)"]
  AppModule --> SessionsModule["SessionsModule"]
  AppModule --> AuditModule["AuditModule (Leaf Core)\nAuthAuditLogEntity, AuthAuditLogRepository,\nAuthAuditService, AuthAuditListener,\nAuditMetadataSanitizer, AuditContextEnricher,\nAuthAuditMaintenanceService"]

  AdminModule --> AdminAuthAuditModule["AdminAuthAuditModule\n(AdminAuthAuditController,\nAdminAuthAuditService, DTOs)"]
  AdminModule -. "Future submodules" .-> FutureAdmin["AdminUsersModule / AdminSessionsModule / ..."]

  AdminAuthAuditModule --> AuditModule
  AdminAuthAuditModule --> AdminDecorator["@AdminController('auth-audit')\n(Prefix + RolesGuard + @Roles + Swagger)"]
  AdminDecorator --> RolesGuard["@common/guards/RolesGuard\n+ @common/decorators/Roles"]

  AuthModule --> AuditModule
  UsersModule --> AuditModule
  SessionsModule --> AuditModule
  TotpModule["TotpModule"] -. "security.* events\n(EventEmitter2)" .-> AuditModule

  AuditModule --> Infra["DatabaseModule (TransactionService)\nCryptoModule (PepperService)\nRedisModule, CommonModule (@Global)"]
```

### Architectural Separation Principles
1. **Single Owner of Persistence:** `AuditModule` owns `AuthAuditLogEntity` (`TypeOrmModule.forFeature([AuthAuditLogEntity])`), `AuthAuditLogRepository`, and all write/retention invariants. `AdminAuthAuditModule` does **not** duplicate the entity or raw TypeORM repository — it imports `AuditModule` and calls narrow, well-defined repository methods.
2. **No Monolithic `AdminController`:** `AdminModule` declares `controllers: []`. Each admin submodule owns its own controller, service, and DTOs.
3. **Uniform Admin Protection:** A shared `@AdminController(path, roles?)` decorator in `src/modules/admin/decorators/admin-controller.decorator.ts` composes `@Controller('admin/<path>')`, `@UseGuards(RolesGuard)`, `@Roles(roles)`, `@ApiBearerAuth()`, and `@ApiTags(...)` so every admin submodule inherits route prefixing and RBAC by default.

---

## 4. Proposed Folder Structure

> **Location justification (`src/modules/admin/` vs. `src/admin/`):**
> The specification illustrated `src/admin/modules/auth-audit/`. In `nest-auth-starter`, every domain module lives under `src/modules/` and [tsconfig.json](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/tsconfig.json) defines `@modules/* -> ./src/modules/*` (plus `@common/*`, `@config/*`, `@infrastructure/*`, `@i18n/*`). Placing the admin layer at **`src/modules/admin/`** keeps `@modules/admin/*` working cleanly with zero changes to `tsconfig.json`, `vitest.config*.ts`, or `nest-cli.json`. *(If you strongly prefer a top-level `src/admin/` directory with a new `@admin/*` alias, see Open Question #4 in Section 12.)*

Because neither `AuditModule` nor `AdminModule` exists on disk yet, all audit and admin files below are `[NEW]`, and existing shared files are `[MODIFIED]`. No existing files need to be `[MOVED]` or `[DELETED]`.

```text
src/
├── app.module.ts                                         # [MODIFIED] Import AuditModule and AdminModule (+ EventEmitterModule when write-side is implemented)
├── main.ts                                               # [MODIFIED] Wire RequestContext hook (write-side phase); installAuthNoStoreHook already called here
├── common/
│   ├── common.module.ts                                  # [MODIFIED] Export RolesGuard (optional, for explicit DI clarity) + ClsModule (write-side phase)
│   └── utils/
│       └── auth-no-store.hook.ts                         # [MODIFIED] Extend AUTH_NO_STORE_PATH to include `admin` (/api/v1/admin/* -> Cache-Control: no-store)
├── i18n/
│   ├── en/response.json                                  # [MODIFIED] Add response.admin.authAudit.* message keys
│   └── ar/response.json                                  # [MODIFIED] Add Arabic response.admin.authAudit.* message keys
├── infrastructure/
│   └── database/
│       └── migrations/
│           └── 1770000000006-AddAuthAuditLogs.ts         # [NEW] auth_audit_logs table, CHECKs, indexes, triggers (see Open Question #1 re: DELETE)
└── modules/
    ├── audit/                                            # [NEW] Core write-side leaf module (unchanged ownership; no admin HTTP controller)
    │   ├── audit.module.ts                               # [NEW] Exports AuthAuditService and AuthAuditLogRepository
    │   ├── constants/audit.constants.ts                  # [NEW] Sanitizer limits & constants
    │   ├── entities/auth-audit-log.entity.ts             # [NEW] AuthAuditLogEntity extending AbstractCreatedEntity
    │   ├── enums/
    │   │   ├── auth-audit-event-type.enum.ts             # [NEW] 35 allowlisted event types
    │   │   ├── auth-audit-outcome.enum.ts                # [NEW] success | failure | denied
    │   │   └── auth-audit-severity.enum.ts               # [NEW] info | warn | critical
    │   ├── events/auth-audit.event.ts                    # [NEW] Post-tx async audit event contract
    │   ├── interfaces/
    │   │   ├── auth-audit-event-map.interface.ts         # [NEW] Compile-time metadata map
    │   │   └── auth-audit.interface.ts                   # [NEW] Write params & record types
    │   ├── listeners/auth-audit.listener.ts              # [NEW] Async EventEmitter2 listener + shutdown drain
    │   ├── repositories/auth-audit-log.repository.ts     # [NEW] Append, findAll, findById, deleteById (admin-scoped), pruneExpired
    │   └── services/
    │       ├── audit-context-enricher.service.ts         # [NEW] CLS enrichment, IP validation, identifier HMAC
    │       ├── audit-metadata-sanitizer.service.ts       # [NEW] Redaction & 3072-byte cap
    │       ├── auth-audit-maintenance.service.ts         # [NEW] Scheduled retention pruning cron
    │       └── auth-audit.service.ts                     # [NEW] recordInTransaction, recordBestEffort, emitPostTx
    └── admin/                                            # [NEW] Central administrative layer
        ├── admin.module.ts                               # [NEW] Imports child admin submodules (AdminAuthAuditModule, future modules); controllers: []
        ├── decorators/
        │   └── admin-controller.decorator.ts             # [NEW] Composed @AdminController(path, roles?) applying prefix, RolesGuard, @Roles, Swagger
        └── modules/
            └── auth-audit/                               # [NEW] First independent admin submodule
                ├── admin-auth-audit.module.ts            # [NEW] Imports AuditModule; declares controller & service
                ├── admin-auth-audit.controller.ts        # [NEW] GET /admin/auth-audit, GET /admin/auth-audit/:id, DELETE /admin/auth-audit/:id
                ├── admin-auth-audit.controller.spec.ts   # [NEW] Unit tests for controller & decorator metadata
                ├── admin-auth-audit.service.ts           # [NEW] Orchestrates list, getById (404), deleteById (404) & DTO mapping
                ├── admin-auth-audit.service.spec.ts      # [NEW] Unit tests for service logic & AppException.notFound()
                └── dto/
                    └── auth-audit-record-response.dto.ts # [NEW] Explicit response serialization DTO (omits identifierHash & pepperVersion)

test/
├── helpers/
│   ├── reset-audit-logs.ts                               # [NEW] Safe cleanup helper for integration suites
│   └── flush-audit-events.ts                             # [NEW] Async listener flush helper
├── audit-repositories.int-spec.ts                        # [NEW] PostgreSQL repository & constraint integration tests
└── admin-auth-audit.e2e-spec.ts (or .int-spec.ts)        # [NEW] Full HTTP tests for all 3 admin endpoints (200/204/400/401/403/404) & auth write regression
```

> **Note on `admin.controller.ts`:** Intentionally **omitted** (not created). See Section 8.3 for justification.

---

## 5. Endpoint Definitions

All endpoints inherit `API_PREFIX = 'api/v1'` from `src/main.ts`, `Cache-Control: no-store` from `installAuthNoStoreHook`, global `AccessTokenGuard` + `CookieCsrfGuard` + `CustomThrottlerGuard`, and `@AdminController('auth-audit')` (`RolesGuard` + `@Roles([SystemRoleEnum.ADMIN, SystemRoleEnum.SUPER_ADMIN])`).

> **Scope Constraint:** No pagination, filtering, or sorting query parameters or custom query logic are implemented here. These capabilities will be added later through a standardized application-wide approach.

### 5.1 Endpoint Summary Table

| Method | Controller Route | Full External Path | Description | Success Status |
|---|---|---|---|---|
| `GET` | `/admin/auth-audit` | `GET /api/v1/admin/auth-audit` | Retrieve all authentication audit records | `200 OK` |
| `GET` | `/admin/auth-audit/:id` | `GET /api/v1/admin/auth-audit/:id` | Retrieve a single authentication audit record by UUID | `200 OK` |
| `DELETE` | `/admin/auth-audit/:id` | `DELETE /api/v1/admin/auth-audit/:id` | Delete a single authentication audit record by UUID | `204 No Content` *(or `200 OK` — see Section 12)* |

### 5.2 Shared Response DTO (`AuthAuditRecordResponseDto`)

Every read endpoint maps `AuthAuditLogEntity` into `AuthAuditRecordResponseDto` (never returning raw TypeORM entities directly, and **always omitting** internal cryptographic columns `identifierHash` and `pepperVersion`):

```ts
export class AuthAuditRecordResponseDto {
  id: string;
  createdAt: Date;
  eventType: AuthAuditEventType;
  outcome: AuthAuditOutcome;
  severity: AuthAuditSeverity;
  userId: string | null;
  actorId: string | null;
  sessionId: string | null;
  requestId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  deviceId: string | null;
  failureReason: string | null;
  metadata: Record<string, unknown>;
}
```

### 5.3 Per-Endpoint Contracts

#### 1. `GET /admin/auth-audit` — Retrieve All Records
- **Request Params / Query / Body:** None. (Any unknown query params are ignored or rejected if a query DTO is later added; no query DTO is bound in this phase.)
- **Controller Decorators:** `@Get()`, `@ResponseMessage('response.admin.authAudit.listRetrieved')`, `@AuthThrottle('authUserIp', 'authUserIdentifier')`, `@ApiOperation(...)`, `@ApiOkResponse(...)`.
- **Response Shape (`200 OK` via `ResponseInterceptor`):**
  ```json
  {
    "success": true,
    "statusCode": 200,
    "message": "Authentication audit records retrieved successfully.",
    "data": [
      {
        "id": "uuid",
        "createdAt": "2026-11-23T12:00:00.000Z",
        "eventType": "login_success",
        "outcome": "success",
        "severity": "info",
        "userId": "uuid",
        "actorId": null,
        "sessionId": "uuid",
        "requestId": "uuid",
        "ipAddress": "203.0.113.10",
        "userAgent": "Mozilla/5.0 ...",
        "deviceId": "dev-123",
        "failureReason": null,
        "metadata": { "method": "password", "evictedSessionCount": 0 }
      }
    ],
    "timestamp": "2026-11-23T12:00:01.000Z",
    "path": "/api/v1/admin/auth-audit",
    "requestId": "server-uuid"
  }
  ```
- **Error Status Codes:**
  - `401 Unauthorized` — missing, expired, or invalid access token (`AccessTokenGuard`).
  - `403 Forbidden` — authenticated user does not hold `ADMIN` or `SUPER_ADMIN` (`RolesGuard`).
  - `429 Too Many Requests` — throttle exceeded (`CustomThrottlerGuard`).

#### 2. `GET /admin/auth-audit/:id` — Retrieve Record by ID
- **Request Params:** `id` validated with `@Param('id', new ParseUUIDPipe())` (matching `SessionsController.revokeSession`). Invalid UUID returns `400 Bad Request`.
- **Controller Decorators:** `@Get(':id')`, `@ResponseMessage('response.admin.authAudit.retrieved')`, `@AuthThrottle('authUserIp', 'authUserIdentifier')`, `@ApiOperation(...)`, `@ApiOkResponse(...)`, `@ApiNotFoundResponse(...)`.
- **Service Behavior:** Calls `authAuditLogRepository.findById(id)`. If `null`, throws `AppException.notFound()` (`404 RESOURCE_NOT_FOUND`, localized via `error.notFound`). Otherwise returns `AuthAuditRecordResponseDto`.
- **Response Shape (`200 OK` via `ResponseInterceptor`):** Standard `ApiSuccessResponse<AuthAuditRecordResponseDto>`.
- **Error Status Codes:** `400 Bad Request` (invalid UUID), `401 Unauthorized`, `403 Forbidden`, `404 Not Found` (`RESOURCE_NOT_FOUND`), `429 Too Many Requests`.

#### 3. `DELETE /admin/auth-audit/:id` — Delete Record by ID
- **Request Params:** `id` validated with `@Param('id', new ParseUUIDPipe())`.
- **Controller Decorators:** `@Delete(':id')`, `@HttpCode(HttpStatus.NO_CONTENT)` *(matching `SessionsController.revokeSession`; see Open Question #5 if `200 OK` with JSON envelope is preferred)*, `@AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')`, `@ApiOperation(...)`, `@ApiNoContentResponse(...)`, `@ApiNotFoundResponse(...)`.
- **Service Behavior:** Calls `authAuditLogRepository.deleteById(id)` (which checks affected row count and returns `boolean`). If no row was deleted (`false`), throws `AppException.notFound()` (`404 RESOURCE_NOT_FOUND`). On success, emits an `AppLogger.securityEvent('admin.auth_audit_deleted', { actorId: currentUser.userId, targetAuditId: id })` structured log so the administrative deletion itself leaves an operational trail.
- **Response Shape:** `204 No Content` (empty body — handled natively by `ResponseInterceptor` when `statusCode === HttpStatus.NO_CONTENT`).
- **Error Status Codes:** `400 Bad Request` (invalid UUID), `401 Unauthorized`, `403 Forbidden`, `404 Not Found` (`RESOURCE_NOT_FOUND`), `429 Too Many Requests`.

---

## 6. Module Dependencies

| Module | Imports | Controllers | Providers | Exports |
|---|---|---|---|---|
| **`AppModule`** | Existing modules + `AuditModule` + `AdminModule` (+ `EventEmitterModule.forRoot()` for write-side) | None | Existing 3 `APP_GUARD`s (unchanged) | — |
| **`AdminModule`** | `AdminAuthAuditModule` (+ future `Admin*Module`s) | **None** (`[]`) | None | None |
| **`AdminAuthAuditModule`** | `AuditModule` | `AdminAuthAuditController` | `AdminAuthAuditService` | None |
| **`AuditModule`** *(Leaf Core)* | `TypeOrmModule.forFeature([AuthAuditLogEntity])`, `DatabaseModule`, `CryptoModule`, `RedisModule` *(plus `@Global()` `CommonModule`, `ConfigModule`, `EventEmitterModule`)* | None | `AuthAuditLogRepository`, `AuthAuditService`, `AuthAuditListener`, `AuditMetadataSanitizer`, `AuditContextEnricher`, `AuthAuditMaintenanceService` | `AuthAuditService`, `AuthAuditLogRepository` |
| **`AuthModule` / `UsersModule` / `SessionsModule`** | Existing imports + `AuditModule` *(never `AdminModule`)* | Existing controllers | Existing services | Existing exports |
| **`TotpModule`** | Existing imports *(zero imports of `AuditModule` or `AdminModule`; emits `@common/events/security.events.js`)* | None | Existing services | Existing exports |

### Keeping the Audit-Writing Side Intact
- `AuditModule` remains a **pure leaf module** with zero knowledge of `AdminModule` or HTTP controllers.
- Write-side callers (`LoginService`, `SignupService`, `RefreshService`, `PasswordManagementService`, `OAuthAuthService`, `UsersService`, `UserSecurityService`, `SessionsService`) import `AuditModule` and inject only `AuthAuditService` (`recordInTransaction`, `recordBestEffort`, `emitPostTx`).
- `AdminAuthAuditModule` imports `AuditModule` and injects `AuthAuditLogRepository` (and `AppLogger` from `@Global()` `CommonModule`) solely for administrative read/delete operations.
- **Zero Circular Dependencies:** The dependency graph is a strict DAG:
  - `AppModule -> AdminModule -> AdminAuthAuditModule -> AuditModule -> Infrastructure`
  - `AppModule -> FeatureModules -> AuditModule -> Infrastructure`
  - Neither `AuditModule` nor any feature module imports `AdminModule` or `AdminAuthAuditModule`.

---

## 7. Authorization Strategy

### 7.1 Reuse Existing RBAC Primitives (No New Permission System)
- **Authentication:** Enforced automatically on every non-`@Public()` route by the global `AccessTokenGuard` registered in `AppModule`. It verifies the RS256 JWT, validates active session JTI in Redis, and attaches `request.user: AuthenticatedUser` (including `user.role: SystemRoleEnum`).
- **Authorization:** Enforced by the existing [RolesGuard](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/guards/roles.guard.ts) + [Roles](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/decorators/roles.decorator.ts) decorator + [SystemRoleEnum](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/enums/roles.enum.ts).
- **Allowed Roles:**
  - Default for all Admin endpoints: **`[SystemRoleEnum.ADMIN, SystemRoleEnum.SUPER_ADMIN]`**.
  - Individual handlers can narrow roles via method-level `@Roles([SystemRoleEnum.SUPER_ADMIN])` because `RolesGuard` uses `reflector.getAllAndOverride(Roles, [context.getHandler(), context.getClass()])` (handler metadata overrides class metadata cleanly). *(See Open Question #2 regarding whether `DELETE /admin/auth-audit/:id` should require `SUPER_ADMIN` only.)*
  - `SystemRoleEnum.USER` receives `403 Forbidden` (`AUTHZ_FORBIDDEN`); unauthenticated callers receive `401 Unauthorized`.

### 7.2 Aggregate-Level Protection via Shared `@AdminController()` Decorator
Because `RolesGuard` must remain opt-in (not added to `AppModule`'s global `APP_GUARD` array, per [phase-03-module-graph-infra-seams.md](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/docs/refactoring/phase-03-module-graph-infra-seams.md) and `test/auth-http.int-spec.ts`) and NestJS does not allow applying a guard to an entire `@Module()` directly, we enforce aggregate default protection through a single composed class decorator in `src/modules/admin/decorators/admin-controller.decorator.ts`:

```ts
import { applyDecorators, Controller, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '@common/decorators/roles.decorator.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { RolesGuard } from '@common/guards/roles.guard.js';

export const DEFAULT_ADMIN_ROLES: SystemRoleEnum[] = [
  SystemRoleEnum.ADMIN,
  SystemRoleEnum.SUPER_ADMIN,
];

export function AdminController(
  subPath: string,
  roles: SystemRoleEnum[] = DEFAULT_ADMIN_ROLES,
) {
  const normalized = subPath.replace(/^\/+/, '');
  return applyDecorators(
    Controller(`admin/${normalized}`),
    UseGuards(RolesGuard),
    Roles(roles),
    ApiBearerAuth(),
    ApiTags(`Admin - ${normalized}`),
  );
}
```

- **How new admin submodules inherit protection:** Any new admin controller simply writes `@AdminController('users')` or `@AdminController('auth-audit')` instead of raw `@Controller(...)`. It automatically gets:
  1. Consistent `/admin/<subPath>` route prefix (externally `/api/v1/admin/<subPath>`).
  2. `@UseGuards(RolesGuard)` applied at the controller level.
  3. `@Roles([SystemRoleEnum.ADMIN, SystemRoleEnum.SUPER_ADMIN])` default role requirement (never accidentally left unguarded).
  4. Consistent Swagger `@ApiBearerAuth()` and `@ApiTags(...)` documentation.
- **How `RolesGuard`'s dependencies resolve:** `RolesGuard` depends solely on `Reflector` (`@nestjs/core`), which NestJS provides globally in every module container. NestJS instantiates `RolesGuard` cleanly via `@UseGuards(RolesGuard)` without requiring every admin submodule to manually list `RolesGuard` in its `providers`. Exporting `RolesGuard` from `@Global()` `CommonModule` is optional (recommended for singleton reuse and clean testability).
- **Additional HTTP Security:** Update [auth-no-store.hook.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/utils/auth-no-store.hook.ts) to `^/${API_PREFIX}/(?:auth|sessions|users|admin)(?:/|$)` so all `/api/v1/admin/*` responses always include `Cache-Control: no-store`.
- **Known JWT Role-Staleness Note:** `RolesGuard` evaluates `request.user.role` from the verified RS256 access token; revoking a downgraded admin's sessions via `SessionsService.revokeAllForUser` immediately blocks further access via Redis JTI fencing.

---

## 8. NestJS Limitations & Design Decisions

### 8.1 Controller Aggregation Limitation
In NestJS, **controllers are registered per `@Module({ controllers: [...] })` — a controller cannot contain, nest, or aggregate other controllers**. Putting all admin routes in a single `AdminController` quickly creates a god-class with bloated constructor dependencies across every domain. Instead, **module composition** (`AdminModule` importing independent child modules such as `AdminAuthAuditModule`) is the idiomatic NestJS mechanism for aggregating controllers while keeping each submodule decoupled.

### 8.2 Route Prefixing Options Compared

| Option | How It Works | Pros | Cons |
|---|---|---|---|
| **Option A: `RouterModule.register()` in `AdminModule`** | `RouterModule.register([{ path: 'admin', module: AdminModule, children: [{ path: 'auth-audit', module: AdminAuthAuditModule }] }])` with `@Controller()` on child controller | Centralizes `/admin` prefix in one tree inside `AdminModule`; child controllers stay path-agnostic | **Test footgun:** Unit/integration tests importing `AdminAuthAuditModule` directly (without `AdminModule` + `RouterModule`) lose the `/admin` prefix; prefix is invisible when reading the controller file; does **not** enforce `RolesGuard`/`@Roles` automatically (still needs a decorator or custom guard) |
| **Option B: Plain `@Controller('admin/auth-audit')` + manual `@UseGuards(RolesGuard)` + `@Roles(...)`** | Every admin controller repeats prefix, guard, roles, and Swagger decorators manually | Works identically in isolated module tests; explicit when reading the controller file | Error-prone boilerplate — easy for a future submodule to forget `@UseGuards(RolesGuard)` or `@Roles(...)` or mistype the `/admin/` prefix |
| **Option C (Recommended): Shared `@AdminController('auth-audit')` Composed Decorator** | Single `applyDecorators(...)` helper in `src/modules/admin/decorators/` applying `Controller('admin/' + subPath)`, `UseGuards(RolesGuard)`, `Roles(DEFAULT_ADMIN_ROLES)`, `ApiBearerAuth()`, and `ApiTags(...)` | **Solves both routing AND default authorization in one place**; impossible to forget `RolesGuard`/`@Roles`; works identically when testing `AdminAuthAuditModule` standalone or inside `AppModule`; fully compatible with Fastify v5 and `@nestjs/swagger`; zero `RouterModule` indirection | Requires team convention (and a simple unit/lint test) that every controller under `src/modules/admin/modules/` uses `@AdminController(...)` |

**Chosen Approach:** **Option C — Shared `@AdminController()` Composed Decorator** combined with **`AdminModule` importing independent child submodules**. It gives the central consistency of `RouterModule` while also guaranteeing default `RolesGuard` authorization and standalone-test parity.

### 8.3 Is `admin.controller.ts` Necessary?
**Recommendation: No — do NOT create `admin.controller.ts`.**
- None of the required endpoints live at `/admin` root; all three live under `/admin/auth-audit`.
- Creating an empty `AdminController` adds dead code (and would conflict with the repo's dead-code hygiene rules established in [phase-01-dead-code-constants-types.md](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/docs/refactoring/phase-01-dead-code-constants-types.md)).
- If a genuine cross-cutting root endpoint (e.g., `GET /admin/summary`) is ever required in the future, `AdminController` can be added directly to `AdminModule` without touching any child submodule.

### 8.4 Module Encapsulation & Circular-Dependency Avoidance
- NestJS modules encapsulate their `providers` by default: `AdminAuthAuditModule` cannot inject `AuthAuditLogRepository` unless `AuditModule` explicitly adds `AuthAuditLogRepository` to `exports` and `AdminAuthAuditModule` adds `AuditModule` to `imports`.
- `AdminModule` imports `AdminAuthAuditModule` so NestJS discovers and mounts `AdminAuthAuditController` when `AppModule` imports `AdminModule`. `AdminModule` does **not** need to re-export `AdminAuthAuditService` because no outside module consumes admin services.
- Never import `AdminModule` from `AuditModule`, `AuthModule`, `UsersModule`, or `SessionsModule`; never create barrel `index.ts` files for NestJS modules/providers.

---

## 9. Required File Changes

> **Reminder:** Because neither `AuditModule` nor `AdminModule` exists on disk yet, there are no files to move or delete. The checklist below covers both the core `AuditModule` prerequisite (summarized cleanly) and the new `AdminModule` + `AdminAuthAuditModule` layer.

### Create (`[NEW]`)
- **Admin Layer (`src/modules/admin/`):**
  - [ ] `src/modules/admin/admin.module.ts` — Central admin aggregator importing `AdminAuthAuditModule` (`controllers: []`).
  - [ ] `src/modules/admin/decorators/admin-controller.decorator.ts` — Composed `@AdminController(subPath, roles?)` decorator (`Controller`, `UseGuards(RolesGuard)`, `Roles`, `ApiBearerAuth`, `ApiTags`).
  - [ ] `src/modules/admin/modules/auth-audit/admin-auth-audit.module.ts` — Imports `AuditModule`; registers `AdminAuthAuditController` and `AdminAuthAuditService`.
  - [ ] `src/modules/admin/modules/auth-audit/admin-auth-audit.controller.ts` — Implements `GET /admin/auth-audit`, `GET /admin/auth-audit/:id`, and `DELETE /admin/auth-audit/:id`.
  - [ ] `src/modules/admin/modules/auth-audit/admin-auth-audit.service.ts` — Implements `findAll()`, `findById(id)`, `deleteById(id, actorId)`, `AppException.notFound()`, and DTO mapping.
  - [ ] `src/modules/admin/modules/auth-audit/dto/auth-audit-record-response.dto.ts` — Response DTO omitting `identifierHash` and `pepperVersion`.
  - [ ] `src/modules/admin/modules/auth-audit/admin-auth-audit.controller.spec.ts` — Controller + `@AdminController` metadata & guard unit tests.
  - [ ] `src/modules/admin/modules/auth-audit/admin-auth-audit.service.spec.ts` — Service unit tests (`findAll`, `findById`, `deleteById`, `404` paths, DTO redaction).
- **Core Audit Leaf Module Prerequisite (`src/modules/audit/` & DB migration, if not already implemented prior to Admin phase):**
  - [ ] `src/infrastructure/database/migrations/1770000000006-AddAuthAuditLogs.ts`
  - [ ] `src/modules/audit/audit.module.ts`, `entities/auth-audit-log.entity.ts`, `enums/*`, `interfaces/*`, `constants/*`, `events/*`, `listeners/*`, `repositories/auth-audit-log.repository.ts`, `services/*` (write-side recording, sanitization, context enrichment, retention cron) + co-located `*.spec.ts` files.
- **Integration / E2E Tests:**
  - [ ] `test/helpers/reset-audit-logs.ts` & `test/helpers/flush-audit-events.ts`
  - [ ] `test/audit-repositories.int-spec.ts`
  - [ ] `test/admin-auth-audit.int-spec.ts` (and/or `test/admin-auth-audit.e2e-spec.ts` matching repo test scripts)

### Update (`[MODIFIED]`)
- [ ] `src/app.module.ts` — Register `AuditModule` and `AdminModule` (do **not** modify the 3 `APP_GUARD` entries).
- [ ] `src/common/common.module.ts` — Provide & export `RolesGuard` (optional singleton registration; keeps `RolesGuard` opt-in, never global).
- [ ] `src/common/utils/auth-no-store.hook.ts` — Update `AUTH_NO_STORE_PATH` regex to `^/${API_PREFIX}/(?:auth|sessions|users|admin)(?:/|$)`.
- [ ] `src/i18n/en/response.json` & `src/i18n/ar/response.json` — Add `response.admin.authAudit.listRetrieved`, `response.admin.authAudit.retrieved`, and (if `200 OK` is chosen for `DELETE`) `response.admin.authAudit.deleted`.
- [ ] `test/migrations.migration.int-spec.ts` — Verify `1770000000006-AddAuthAuditLogs` `up()` / `down()` / `up()` and `schemaDiff.upQueries === []`.
- [ ] `docs/implementation/README.md` & `docs/auth-plan.md` — Document the new `AdminModule` and `/api/v1/admin/auth-audit` endpoints.

### Move (`[MOVED]`) / Delete (`[DELETED]`)
- **None** — no existing source files for audit or admin exist in `src/` today.

---

## 10. Migration Considerations

### 10.1 Route Changes & Backward Compatibility
- The previous draft plan proposed `GET /api/v1/admin/audit-logs`, whereas this specification standardizes on `/api/v1/admin/auth-audit` (`GET`, `GET /:id`, `DELETE /:id`).
- Because **no audit endpoints have been implemented or deployed yet**, there are **zero breaking changes** for live clients and no deprecated route aliases or redirects are needed.

### 10.2 Database Changes & Immutability Trigger Tension
- Migration `1770000000006-AddAuthAuditLogs.ts` creates `auth_audit_logs` extending `AbstractCreatedEntity` (`id`, `created_at`, `event_type`, `outcome`, `severity`, `user_id`, `actor_id`, `session_id`, `request_id`, `ip_address`, `user_agent`, `device_id`, `identifier_hash`, `pepper_version`, `failure_reason`, `metadata`) with `CHECK` constraints and indexes, maintaining `schemaDiff.upQueries === []`.
- **Critical DB consideration:** Supporting `DELETE /admin/auth-audit/:id` directly interacts with the `BEFORE UPDATE OR DELETE` PostgreSQL immutability trigger from the previous plan:
  - If the trigger is kept, `AuthAuditLogRepository.deleteById(id)` must execute inside a transaction setting a dedicated session flag (e.g., `SELECT set_config('app.audit_admin_delete', 'on', true)` or reusing `app.audit_retention_prune = 'on'`) so accidental raw `DELETE` queries remain blocked while explicit single-row admin deletions succeed.
  - See **Open Question #1** in Section 12 for explicit approval before writing the migration.

### 10.3 Impact on Clients, Caching & Documentation
- Extending `installAuthNoStoreHook` to `/api/v1/admin/*` ensures reverse proxies and browsers never cache sensitive audit responses (which include full IP addresses and user agents).
- Swagger/OpenAPI docs will automatically group all three endpoints under `Admin - auth-audit` with Bearer authentication metadata.
- Update `docs/implementation/README.md` and `docs/auth-plan.md` after implementation so documentation matches the live route table.

---

## 11. Testing Strategy

Follow the repository's Vitest setup (`vitest.config.ts`, `vitest.config.integration.ts` with `fileParallelism: false`, `vitest.config.migrations.ts`, `vitest.config.e2e.ts`) and `oxlint --type-aware` gate:

1. **Service Unit Tests (`admin-auth-audit.service.spec.ts`):**
   - `findAll()` returns mapped `AuthAuditRecordResponseDto[]` and strips `identifierHash` and `pepperVersion`.
   - `findById(id)` returns mapped DTO when found and throws `AppException.notFound()` (`404 RESOURCE_NOT_FOUND`) when missing.
   - `deleteById(id, actorId)` calls repository delete, logs `admin.auth_audit_deleted` on success, and throws `AppException.notFound()` (`404 RESOURCE_NOT_FOUND`) when no record exists.
2. **Controller & Guard Metadata Unit Tests (`admin-auth-audit.controller.spec.ts`):**
   - Verifies `@AdminController('auth-audit')` attaches controller path `'admin/auth-audit'`, `RolesGuard` via `GUARDS_METADATA`, and `@Roles([SystemRoleEnum.ADMIN, SystemRoleEnum.SUPER_ADMIN])` metadata.
   - Verifies all 3 controller methods delegate cleanly to `AdminAuthAuditService`.
3. **Authorization & `RolesGuard` Tests:**
   - Reuse and extend [roles.guard.spec.ts](file:///d:/Projects/Backend/Nest.js/Learn/nest-auth-starter/src/common/guards/roles.guard.spec.ts) and HTTP tests verifying:
     - Unauthenticated request → `401 Unauthorized`.
     - Authenticated `SystemRoleEnum.USER` → `403 Forbidden`.
     - Authenticated `SystemRoleEnum.ADMIN` and `SystemRoleEnum.SUPER_ADMIN` → allowed (`200` / `204` / `404`).
   - Confirm `AppModule`'s 3 global `APP_GUARD`s remain untouched (existing `test/auth-http.int-spec.ts` passes unchanged).
4. **HTTP Integration / E2E Tests (`test/admin-auth-audit.int-spec.ts`, migration-backed with `dropSchema: true` + `runMigrations()`):**
   - `GET /api/v1/admin/auth-audit`: `401` anonymous, `403` `USER`, `200` `ADMIN` & `SUPER_ADMIN` returning `ApiSuccessResponse<AuthAuditRecordResponseDto[]>` with `Cache-Control: no-store` and no `identifierHash`/`pepperVersion`.
   - `GET /api/v1/admin/auth-audit/:id`: `400` malformed UUID, `401` anonymous, `403` `USER`, `404` non-existent UUID, `200` existing record.
   - `DELETE /api/v1/admin/auth-audit/:id`: `400` malformed UUID, `401` anonymous, `403` `USER`, `404` non-existent UUID, `204` (or `200`) deletes the row so subsequent `GET /:id` returns `404`.
5. **Regression Tests (Existing Auth & Write-Side Audit Functionality):**
   - Full existing auth/session/OAuth/TOTP/migration suites continue passing unchanged.
   - End-to-end test confirming a real login/logout writes `auth_audit_logs` rows via `AuditModule`, and those rows are immediately visible via `GET /api/v1/admin/auth-audit` and `GET /api/v1/admin/auth-audit/:id`.

---

## 12. Risks & Open Questions

The following contradictions and design choices surfaced during codebase inspection and require your decision before implementation begins:

1. **Contradiction — `DELETE /admin/auth-audit/:id` vs. Append-Only Immutability Triggers (High Priority):**
   - The previous approved plan prohibited HTTP deletion of audit logs and placed a `BEFORE UPDATE OR DELETE` PostgreSQL trigger rejecting any `DELETE` outside retention pruning (`app.audit_retention_prune = 'on'`), plus optional `REVOKE DELETE` hardening.
   - Allowing `DELETE /admin/auth-audit/:id` lets a compromised admin account erase audit evidence over HTTP.
   - **Decision needed:**
     - **Option A (Recommended if HTTP `DELETE` is required):** Keep the `BEFORE UPDATE OR DELETE` + `BEFORE TRUNCATE` triggers for accident-resistance, permit single-row `DELETE` via `AuthAuditLogRepository.deleteById(id)` using `SET LOCAL app.audit_admin_delete = 'on'` inside a transaction, restrict `DELETE` to `SUPER_ADMIN` (or `ADMIN` + `SUPER_ADMIN`), and log every deletion via `AppLogger.securityEvent`.
     - **Option B:** Enforce triggers only on `UPDATE` and `TRUNCATE`, allowing standard `DELETE` queries from the app DB role.
2. **Allowed Roles for `DELETE /admin/auth-audit/:id`:**
   - Should `DELETE /admin/auth-audit/:id` allow both `SystemRoleEnum.ADMIN` and `SystemRoleEnum.SUPER_ADMIN`, or should deletion be restricted via method-level `@Roles([SystemRoleEnum.SUPER_ADMIN])` while `GET` endpoints allow both?
3. **Unbounded `GET /admin/auth-audit` Risk (Operational Risk):**
   - Per requirements, `GET /admin/auth-audit` has no pagination, filtering, or sorting. On a growing `auth_audit_logs` table, an unbounded `SELECT` can cause high memory usage or slow queries.
   - **Recommendation:** Keep a PostgreSQL `SET LOCAL statement_timeout` safety guard (no API pagination/filtering contract change) and prioritize the standardized application-wide pagination/filtering mechanism before production scale.
4. **Folder Location (`src/modules/admin/` vs. `src/admin/`):**
   - Every existing feature module lives under `src/modules/` with `@modules/*` configured in `tsconfig.json`.
   - **Decision needed:** Confirm `src/modules/admin/` (zero `tsconfig.json`/Vitest alias changes) vs. top-level `src/admin/` (requires adding `@admin/*` to `tsconfig.json` and Vitest configs).
5. **`DELETE /admin/auth-audit/:id` Success Response (`204 No Content` vs. `200 OK`):**
   - `SessionsController` (`DELETE /sessions/:id`) returns `204 No Content` (empty body); `UsersController` (`DELETE /users/me`) returns `200 OK` with `ApiSuccessResponse<null>`.
   - **Decision needed:** Confirm `204 No Content` (recommended for REST single-resource deletion) vs. `200 OK` with localized JSON envelope.
6. **Implementation Scope — Write-Side `AuditModule` Prerequisite:**
   - Because `AuditModule`, `AuthAuditLogEntity`, and migration `1770000000006` do **not** exist in `src/` yet, the admin endpoints cannot run against PostgreSQL until the core `AuditModule` schema/repository is created.
   - **Decision needed:** Confirm building the write-side `AuditModule` foundation (Phases 1–3 below) followed by `AdminModule` / `AdminAuthAuditModule` (Phase 4), or building a minimal `AuthAuditLogEntity` + `AdminModule` first and wiring auth event writers afterward.
7. **User Self-Service Security Activity Feed (`GET /users/me/security-events`):**
   - The previous plan included `GET /users/me/security-events`. Confirm that it is intentionally deferred out of this admin refactor and will be tracked separately if still desired.

---

## 13. Implementation Order

Execute strictly phase-by-phase, running the verification gate after each phase:

### Phase 1 — Core Audit Foundations (Write-Side Prerequisite)
- Implement `nestjs-cls` `RequestContextService` + Fastify `onRequest` hook, `redact.util.ts`, `HashPurpose.AUDIT_IDENTIFIER`, `PepperService.hashPairsForAllVersions`, env vars, and generic `TransactionService` (`afterCommit` / `afterExit` + `TRANSACTION_NESTED_GUARD`).
- **Verify:** `npm run build && npm run lint && npm test && npm run check:deploy-config`

### Phase 2 — Leaf `AuditModule`, Entity, Migration & Repository
- Create `AuthAuditLogEntity`, migration `1770000000006-AddAuthAuditLogs.ts` (applying the chosen trigger strategy from Open Question #1), `AuthAuditLogRepository` (including `findAll()`, `findById(id)`, `deleteById(id)`, append, and retention prune), `AuthAuditService`, `AuthAuditListener`, `AuditMetadataSanitizer`, `AuditContextEnricher`, `AuthAuditMaintenanceService`, and test helpers (`resetAuditLogs`, `flushAuditEvents`).
- Register `AuditModule` in `AppModule`.
- **Verify:** `npm run build && npm run lint && npm test && npm run test:migrations && npm run test:integration`

### Phase 3 — Auth / User / Session / TOTP Write Instrumentation
- Wire `AuthAuditService` (and `@common/events/security.events.ts` for `TotpService`) into `LoginService`, `SignupService`, `RefreshService`, `PasswordManagementService`, `OAuthAuthService`, `UsersService`, `UserSecurityService`, and `SessionsService`.
- **Verify:** `npm run build && npm run lint && npm test && npm run test:integration`

### Phase 4 — `AdminModule`, `@AdminController()` Decorator & `AdminAuthAuditModule`
- Optionally export `RolesGuard` from `CommonModule`; extend `installAuthNoStoreHook` to cover `/api/v1/admin/*`.
- Create `src/modules/admin/decorators/admin-controller.decorator.ts`, `src/modules/admin/admin.module.ts`, and `src/modules/admin/modules/auth-audit/` (`AdminAuthAuditModule`, `AdminAuthAuditController`, `AdminAuthAuditService`, `AuthAuditRecordResponseDto`, and unit tests).
- Add bilingual `en`/`ar` response keys in `src/i18n/{en,ar}/response.json`.
- Register `AdminModule` in `AppModule`.
- **Verify:** `npm run build && npm run lint && npm test`

### Phase 5 — HTTP Integration / E2E Tests, Documentation & Full Gate
- Add `test/admin-auth-audit.int-spec.ts` covering all 3 endpoints (`200`, `204`, `400`, `401`, `403`, `404`, `Cache-Control: no-store`) and end-to-end auth write → admin read/delete regression.
- Update `docs/implementation/README.md` and `docs/auth-plan.md`.
- **Verify (Full Gate):**
  ```bash
  npm run build && npm run lint && npm test && npm run check:deploy-config && npm run test:integration && npm run test:migrations
  ```

---

## 14. Out of Scope

- **Pagination, filtering, and sorting** on `GET /admin/auth-audit` (no cursor/offset pagination, no query DTO filters, no custom sorting logic — will be implemented later via a standardized application-wide approach).
- **New authorization / permissions / ABAC system** (strictly reuses existing `RolesGuard`, `@Roles(...)`, and `SystemRoleEnum`).
- **Additional admin submodules** beyond `auth-audit` (only the extensible `AdminModule` container and `@AdminController()` convention are created now).
- **User self-service security feed** (`GET /users/me/security-events`) — deferred outside this admin architecture refactor.
- **Unrelated refactoring** of existing `auth`, `users`, `sessions`, `oauth`, `totp`, or global guard/pipe/filter pipelines.

---

**Status: Awaiting review and approval. No source code has been modified.**
