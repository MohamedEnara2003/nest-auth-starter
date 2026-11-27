# Phase 6 — Pagination Architecture & Implementation Plan

> **Document Type:** Architectural & Implementation Specification (Planning Only — No Code Implemented)
> **Target Repository:** `nest-auth-starter` (NestJS 12 + Fastify v5 + TypeORM + PostgreSQL + Swagger/OpenAPI)
> **Status:** Proposed — Ready for Implementation Review

| ID | Section | Change |
|---|---|---|
| F1 | Sections 5, 8, 9.3, 10, 11, 13 | Bound cursor payload to sort key (`s`) and direction (`d`); validate mismatch in `CursorCodec.decode()` -> `400 validation.cursor.invalid`. |
| F2 | Sections 10, 14 | Split `SortColumnMap` into `{ column: string; cursorSafe: boolean }`; mark `eventType`/`severity` as offset-only (`cursorSafe: false`) and reject non-cursor-safe sorts on cursor endpoints with `400`. |
| F3 | Sections 9.4, 16 | Replaced `created_at::text` + `set_config('DateStyle')` with timezone-independent `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts` via `getRawAndEntities()`. |
| F4 | Sections 11, 14 | Specified full 8-key bilingual (`en`/`ar`) validation list including `validation.cursor.exclusive` and noted the `CustomValidationPipe`/`AllExceptionFilter` regex update required for multi-segment keys. |
| S1 | Sections 2.2, 5, 6, 8.1, 13 | Single `Paginated<T>` class in `src/common/pagination/pagination.types.ts`, re-exported from `response.model.ts` to prevent `instanceof` failures in `ResponseInterceptor`. |
| S2 | Section 8.2 | Extracted `LimitQueryDto`, removed `@ValidateIf` on `after`, removed redundant `@Type(() => Number)`, and moved `sortOrder` default to `applyAllowlistedSort()`. |
| S3 | Section 9.3 | Added explicit bidirectional navigation truth table (`forward` / `backward`) aligned with the pseudo-algorithm. |
| S4 | Sections 2.1, 9.5, 13, 14, 16 | Moved SQLSTATE `57014` translation out of `AllExceptionFilter` into infrastructure executors/repositories returning `AppException.databaseTimeout()` -> `503` + `Retry-After` (`UQ-03`). |
| S5 | Sections 3.2, 11, 12, 13, 14, 15, 16 | Added `NFR-06` (`page * limit <= MAX_OFFSET`, default `10_000`), opt-in `timeoutMs` on executors, and `UQ-04`. |
| S6 | Sections 14, 16 | *(Superseded by P1)* Previously proposed `/api/v2/admin/auth-audit` versioning. |
| S7 | Sections 5, 8.1, 11 | Made `CursorCodec` generic (structure/type validation only); calling executor injects per-sort-key `id`/`v` validators. |
| S8 | Sections 12, 14 | Marked `Sessions` as optional pagination (bounded per-user list) and documented required composite index `(user_id, created_at, id)` if adopted. |
| P1 | Sections 1.2, 7.2, 14, 15, 16 | Removed `v2` entirely; `GET /api/v1/admin/auth-audit` changes in place to `Paginated<T>` (cursor) without touching `API_PREFIX` or enabling versioning. |
| P2 | Sections 9.5, 13.2 | Added `statement_timeout` save/restore when called inside a caller's transaction, plus integration test. |
| P3 | Sections 5, 9.3, 10 | Extended `SortColumnSpec` with `valueType`, `tieBreakerColumn`, and `tieBreakerType`; removed hard-coded SQL casts and restricted `to_char` to `valueType === 'timestamptz'`. |
| P4 | Section 9.4 | Restricted `paginateCursor` to flat queries (no to-many joins) and required identical `limit + 1` slicing and `before` reversal on both raw rows and entities. |
| P5 | Sections 8.1, 9.3, 13.1 | Clarified that cursor `d` always stores the client-requested direction (never flipped for `before`), with unit test coverage. |
| P6 | Sections 11, 14, 15 | Standardized on dedicated `error.databaseTimeout` i18n key in both `en` and `ar`. |
| P7 | Sections 6, 8.2 | Specified `@MutuallyExclusive` as a property decorator built with `registerDecorator` applied on `before` referencing `after`. |
| P8 | Sections 7.1, 13.1, 14 | Removed `Paginated.of(...)`, added `MAX_OFFSET` note and `page > totalPages` (`200` with `data: []`) contract in 7.1, and added bilingual `validation.cursor.exclusive` test. |
| Q1 | Sections 9.5, 13.2, 15 | Replaced `finally` timeout restore with success-path-only restore (`isTransactionActive`) so `57014` never causes `25P02` to mask `AppException.databaseTimeout()`; documented "No SAVEPOINT; caller rolls back on timeout". |
| Q2 | Sections 5, 9.4, 10 | Separated ORM `property` (`tieBreakerProperty`) from DB `column` (`tieBreakerColumn`) in `SortColumnSpec`; `skip-take` uses `property` while `limit-offset` and cursor use `column`. |
| Q3 | Sections 12, 14, 16 | Documented selective-filter scan limitation on `auth_audit_logs_created_at_idx` and added `UQ-05` for `(event_type, created_at, id)`. |
| Q4 | Sections 9.4, 10 | Added `text` collation rule (`cursorSafe: false` by default unless backed by a matching-collation index). |
| Q5 | Sections 6, 14 | Specified explicit `@ApiPaginatedResponse(Model, { type: 'offset' | 'cursor' })` signature. |
| Q6 | Section 14 | Verified zero `Paginated.of` call sites across `src/` and `test/` via `git grep -n "Paginated\.of" src test`. |
| Q7 | Sections 5, 9.4 | Replaced internal `qb.expressionMap.joinAttributes` check with explicit `hasToManyJoin: false` option on `paginateCursor()`. |
| Q8 | Section 7.1 | Marked `GET /api/v1/users` as an illustrative example only (not in Phase 6 implementation scope). |
| R1 | Sections 5, 9.5, 13.1, 15 | Removed executor-opened transaction branch; `timeoutMs` now requires an active caller transaction (`entityManager.queryRunner?.isTransactionActive`) or throws a programmer error. |

---

## Table of Contents

1. [Overview and Objectives](#1-overview-and-objectives)
2. [Current Architecture Analysis](#2-current-architecture-analysis)
3. [Functional and Non-Functional Requirements](#3-functional-and-non-functional-requirements)
4. [Pagination Strategies Comparison](#4-pagination-strategies-comparison)
5. [Recommended Architecture](#5-recommended-architecture)
6. [Proposed Folder Structure](#6-proposed-folder-structure)
7. [API Request and Response Contracts](#7-api-request-and-response-contracts)
8. [TypeScript Interfaces and DTO Examples](#8-typescript-interfaces-and-dto-examples)
9. [TypeORM and PostgreSQL Implementation Approach](#9-typeorm-and-postgresql-implementation-approach)
10. [Sorting and Filtering Integration](#10-sorting-and-filtering-integration)
11. [Security and Validation](#11-security-and-validation)
12. [Performance and Indexing Considerations](#12-performance-and-indexing-considerations)
13. [Testing Strategy](#13-testing-strategy)
14. [Step-by-Step Implementation Phases](#14-step-by-step-implementation-phases)
15. [Acceptance Criteria](#15-acceptance-criteria)
16. [Risks, Assumptions, and Unresolved Decisions](#16-risks-assumptions-and-unresolved-decisions)

---

## 1. Overview and Objectives

### 1.1 Purpose
`nest-auth-starter` already provides a production-hardened Identity & Access Management (IAM) core (`IamModule`), global response wrapping (`ResponseInterceptor`), bilingual validation (`CustomValidationPipe` + `nestjs-i18n`), and PostgreSQL repositories (`BaseRepository<T>`, `AuthAuditLogRepository`). However, collection endpoints such as `GET /api/v1/admin/auth-audit` and `GET /api/v1/sessions` currently return **unpaginated arrays**.

This plan defines a **reusable, type-safe, database-efficient Pagination subsystem** that:
1. Supports **Offset Pagination** (page-based admin tables) and **Cursor/Keyset Pagination** (scalable, stable, infinite-scroll-ready feeds and append-only logs).
2. Integrates cleanly with existing `ResponseInterceptor`, `CustomValidationPipe`, `AllExceptionFilter`, `BaseRepository<T>`, and `@nestjs/swagger` OpenAPI generation.
3. Separates **pagination**, **sorting**, and **domain filtering** into composable, non-overlapping primitives.
4. Enforces strict security boundaries (column allowlists, bounded limits, sort-bound opaque cursor validation, `MAX_OFFSET` cap, `statement_timeout`, and zero SQL injection surface).
5. Scales seamlessly to future multi-tenant SaaS modules (`Users`, `Tenants`, `Subscriptions`, `Plans`, `Features`, `UsageRecords`, `Notifications`, `AuthAuditLogs`, `Sessions`) without duplicating pagination boilerplate.

### 1.2 Non-Goals
- No universal "God service" that owns business filtering, authorization (`RolesGuard`), or entity-specific projections.
- No GraphQL Relay connection boilerplate (the API is REST + OpenAPI 3.0).
- No API versioning changes; the `auth-audit` wire-shape change is applied in place (starter project, no external consumers).

---

## 2. Current Architecture Analysis

Every claim below is grounded in direct inspection of the repository:

### 2.1 Existing Project Structure & Module Boundaries
- **Global & Cross-Cutting (`src/common/`):**
  - [`CommonModule`](../src/common/common.module.ts) registers `APP_FILTER` (`AllExceptionFilter`), `APP_PIPE` (`CustomValidationPipe`), `RolesGuard`, `RequestContextService` (`nestjs-cls`), `AppI18nModule`, `LoggerModule`, and `InterceptorsModule`.
  - [`ResponseInterceptor`](../src/common/interceptors/response.interceptor.ts) wraps HTTP responses into `ApiSuccessResponse<T>` and **already checks `responseData instanceof Paginated`** to emit `{ success: true, statusCode, message, data: responseData.items, meta: responseData.meta, timestamp, path, requestId }`.
  - [`response.model.ts`](../src/common/types/response.model.ts) **already defines** `PaginationMeta` (`{ page, limit, totalItems, totalPages, hasNext, hasPrev }`) and `Paginated<T>` (`Paginated.of(items, page, limit, total)`).
  - [`swagger-response.dto.ts`](../src/common/swagger/swagger-response.dto.ts) **already defines** `PaginationMetaDto` (matching the existing `PaginationMeta`), though no live controller currently returns `Paginated<T>`.
  - [`CustomValidationPipe`](../src/common/pipes/custom-validation.pipe.ts) enforces `whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`, `enableImplicitConversion: true`, and emits `AppException.validationFailed` with `validation.<field>.invalid` keys matching `/^validation\.[A-Za-z0-9_]+\.invalid$/` (backed by [`src/i18n/en/validation.json`](../src/i18n/en/validation.json) and [`src/i18n/ar/validation.json`](../src/i18n/ar/validation.json), where `validation.page.invalid` already exists).
  - [`AllExceptionFilter`](../src/common/filters/all-exception.filter.ts) maps `RedisUnavailableError` -> `503 SERVICE_UNAVAILABLE` and `AppException` -> localized `ApiErrorResponse` (emitting `Retry-After` whenever `AppException.retryAfterMs` is set). TypeORM `QueryFailedError` (such as PostgreSQL SQLSTATE `57014` `query_canceled`) is **not** handled in `AllExceptionFilter`—and should remain outside the filter, translated instead inside the database infrastructure layer into an `AppException`.
  - [`AppException`](../src/common/exceptions/app.exception.ts) provides `serviceUnavailable(code, message)` (currently without a `retryAfterMs` parameter) and [`src/i18n/en/error.json`](../src/i18n/en/error.json) includes `error.serviceUnavailable`.
  - [`main.ts`](../src/main.ts) sets `app.setGlobalPrefix(API_PREFIX)` (`'api/v1'` from [`api.constants.ts`](../src/common/constants/api.constants.ts)); API prefix stays `api/v1`.
- **Database Infrastructure (`src/infrastructure/database/`):**
  - [`DatabaseModule`](../src/infrastructure/database/database.module.ts) configures TypeORM for PostgreSQL with `autoLoadEntities: true` and exports `TransactionService`.
  - [`BaseRepository<T>`](../src/infrastructure/database/base.repository.ts) wraps `Repository<T>` (constrained to `ObjectLiteral & { id: string }`) with `createQueryBuilder`, `find`, `findOne`, `findAndCount`, `count`, and `EntityManager` propagation.
  - [`AbstractEntity`](../src/infrastructure/database/data-access/abstract.entity.ts) provides UUIDv4 `id`, `timestamptz` `createdAt`, and `updatedAt`; `AbstractCreatedEntity` provides `id` and `createdAt` (used by `AuthAuditLogEntity`).
  - [`TransactionService`](../src/infrastructure/database/transaction.service.ts) enforces non-nested `runInTransaction` and provides `afterCommit` / `afterExit` hooks.
- **IAM Bounded Context (`src/modules/iam/`):**
  - [`IamModule`](../src/modules/iam/iam.module.ts) aggregates `AuthAuditModule`, `CredentialsModule`, `OtpModule`, `TotpModule`, `OAuthModule`, `SessionsModule`, `UsersModule`, and `AuthModule` with **0 circular dependencies**.
  - [`AuthAuditLogRepository`](../src/modules/iam/auth-audit/repositories/auth-audit-log.repository.ts) currently runs `findAll()` inside a transaction with `SELECT set_config('statement_timeout', $1, true)` (`AUDIT_QUERY_TIMEOUT_MS`) ordered by `{ createdAt: 'DESC', id: 'DESC' }`, backed by composite index `auth_audit_logs_created_at_idx` (`("created_at", "id")`) and `auth_audit_logs_user_created_idx` (`("user_id", "created_at", "id")`).
  - [`SessionsService.listActiveForUser`](../src/modules/iam/sessions/sessions.service.ts) fetches active sessions ordered by `{ createdAt: 'DESC' }`, backed by `user_sessions_user_active_created_idx` on `("user_id", "created_at")` (without `id`).

### 2.2 Gap Analysis (Current State vs. Phase 6 Target)

| Area | Verified Current State | Gap to Address in Phase 6 |
|---|---|---|
| **Response Meta & `Paginated<T>`** | `PaginationMeta` has `{ page, limit, totalItems, totalPages, hasNext, hasPrev }` and `Paginated.of(...)` in `response.model.ts`. | Move canonical `Paginated<T>` (`offset()` / `cursor()`, removing `Paginated.of()`) and discriminated `PaginationMeta` union (`paginationType`, `hasNextPage`, `hasPreviousPage`, `nextCursor`, `previousCursor`) to `src/common/pagination/pagination.types.ts` and **re-export** from `response.model.ts` so `instanceof Paginated` never splits across duplicate classes. |
| **Query DTOs** | No shared `LimitQueryDto`, `OffsetPaginationQueryDto`, `CursorPaginationQueryDto`, or `SortQueryDto`. | Add validated query DTOs in `src/common/pagination/dtos/`. |
| **Cursor / Keyset Engine** | Not implemented (`AuthAuditLogRepository.findAll()` returns full table). | Add generic keyset QueryBuilder executor + sort-bound generic `CursorCodec`. |
| **Swagger Decorators** | `ApiWrappedResponse` supports `model` and `isArray`, but not `meta` schema. | Add `@ApiPaginatedResponse(Model, { type })` decorator in `src/common/swagger/api-envelope.decorator.ts`. |
| **DB Timeout Handling** | `AUDIT_QUERY_TIMEOUT_MS` sets `statement_timeout`, but `57014` bubbles as `500`. | Translate SQLSTATE `57014` inside database pagination executors / repositories into `AppException.databaseTimeout()` (`503` + `Retry-After`, `error.databaseTimeout`). |
| **Multi-Segment Validation Keys** | `CustomValidationPipe` & `AllExceptionFilter` only match `validation.<oneSegment>.invalid`. | Widen regex to allow multi-segment keys such as `validation.cursor.exclusive`. |

---

## 3. Functional and Non-Functional Requirements

### 3.1 Functional Requirements
- **FR-01 (Offset Pagination):** Support `page` (1-based) and `limit` query parameters returning items plus `paginationType: 'offset'`, `page`, `limit`, `totalItems`, `totalPages`, `hasNextPage`, and `hasPreviousPage`.
- **FR-02 (Cursor Pagination):** Support `limit`, `after` (forward), and `before` (backward) query parameters returning items plus `paginationType: 'cursor'`, `limit`, `nextCursor`, `previousCursor`, `hasNextPage`, and `hasPreviousPage`.
- **FR-03 (Independent Sorting):** Support `sortBy` and `sortOrder` (`ASC` | `DESC`) mapped strictly through module-defined column allowlists, with automatic tie-breaker ordering.
- **FR-04 (Independent Filtering):** Domain modules retain full ownership of their filter DTOs (`status`, `eventType`, `userId`, `dateFrom`, `dateTo`, etc.) and pass TypeORM predicates/QueryBuilders into the pagination executor.
- **FR-05 (Infinite Scroll Compatibility):** Cursor responses expose `nextCursor` and `hasNextPage` cleanly so frontend clients can drive infinite scroll or "Load More" without client-side offset math.
- **FR-06 (OpenAPI & Envelope Parity):** All paginated endpoints wrap responses in `ApiSuccessResponse<T[]>` with `meta` documented accurately in `openapi.json`.

### 3.2 Non-Functional Requirements
- **NFR-01 (Query Efficiency):** Cursor/Keyset queries must execute in **`O(log N + limit)`** time using PostgreSQL composite index scans (zero `OFFSET` row scanning, zero `COUNT(*)`).
- **NFR-02 (Deterministic Ordering):** Every paginated query must guarantee a total order using a unique tie-breaker column (`tieBreakerColumn`, typically `id`), preventing skipped or duplicated rows when multiple rows share identical sort values.
- **NFR-03 (Strict Layering):** `src/common/` and `src/infrastructure/database/` must never import from `src/modules/`.
- **NFR-04 (Bounded Resource Usage):** Enforce `1 <= limit <= 100` (default `20`), reject malformed or sort-mismatched cursors with `400 VALIDATION_FAILED`, and support opt-in transaction-scoped `statement_timeout` on executors without leaking into caller transactions.
- **NFR-05 (Bilingual Validation):** All new validation and error keys must exist in both `src/i18n/en/*.json` and `src/i18n/ar/*.json`.
- **NFR-06 (Deep-Offset Guardrail):** Offset endpoints must enforce `page * limit <= MAX_OFFSET` (default `10_000`, constant in `pagination.constants.ts`); violations fail fast with `400 VALIDATION_FAILED` (`validation.page.invalid`) before hitting PostgreSQL.

---

## 4. Pagination Strategies Comparison

### 4.1 Strategy Matrix

| Dimension | Offset Pagination | Cursor Pagination (Backed by Keyset SQL) | Infinite Scroll (Consumer Pattern) |
|---|---|---|---|
| **Query Parameters** | `?page=1&limit=20` | `?limit=20&after=<cursor>` or `?limit=20&before=<cursor>` | Uses Cursor (`?limit=20&after=<nextCursor>`) |
| **SQL Execution** | `OFFSET (page - 1) * limit LIMIT limit` + `COUNT(*)` | Keyset tuple predicate `(col, tie) < ($1, $2) LIMIT limit + 1` | Same as Cursor |
| **Total Count (`totalItems`)** | Exact count (`getManyAndCount`) | **Omitted** (avoids expensive full-table/index `COUNT(*)`) | Omitted |
| **Random Page Jump** | **Yes** (`page=5`, capped at `MAX_OFFSET`) | No (sequential `after` / `before` navigation) | No |
| **Large Dataset Performance** | Degrades linearly (`O(offset + limit)`) as `page` grows | **Constant / Index-bounded (`O(log N + limit)`)** at any depth | Constant / Index-bounded |
| **Drift Under Concurrent Writes** | Susceptible (row inserts/deletes shift page boundaries) | **Immune** (anchored to last seen `(sortValue, tieBreaker)`) | Immune |
| **Best-Fit Use Cases** | Admin data tables with page numbers (`Users`, `Plans`, `Tenants`) | Append-only logs, feeds, timelines (`AuthAuditLogs`, `UsageRecords`, `Notifications`) | Activity feeds, infinite-scroll drawers, mobile lists |

### 4.2 Relationship Between Cursor and Keyset Pagination
**Architectural Decision:** Do **not** create two separate public API strategies for "Cursor" and "Keyset".
- **Cursor Pagination** is the **public API contract** (`after`, `before`, `limit`, `nextCursor`, `previousCursor`).
- **Keyset Pagination** is the **internal PostgreSQL execution technique** (`(col, tie) < ($1, $2)`) that powers Cursor Pagination efficiently.

---

## 5. Recommended Architecture

The pagination subsystem is split cleanly across two existing layers—keeping HTTP/DTO contracts in `src/common/pagination/` and TypeORM/PostgreSQL query execution + SQLSTATE `57014` translation in `src/infrastructure/database/pagination/`:

```mermaid
flowchart TD
  subgraph Presentation["Feature Module (e.g., AuthAudit, Users, Sessions)"]
    Ctrl["Controller\n(@Query() query: ListAuditLogsQueryDto)"]
    Svc["Service\n(AuthZ + Domain Filters + DTO Mapping)"]
    Repo["Domain Repository\n(extends BaseRepository<Entity>)"]
  end

  subgraph Common["src/common/pagination/ (Transport & Contracts)"]
    DTOs["LimitQueryDto / OffsetPaginationQueryDto\nCursorPaginationQueryDto / SortQueryDto"]
    Types["Single Paginated<T> Class\nOffsetPaginationMeta / CursorPaginationMeta"]
    Codec["Generic CursorCodec\n(encode / decode / sort-binding check)"]
    Swag["@ApiPaginatedResponse()"]
  end

  subgraph Infra["src/infrastructure/database/pagination/ (TypeORM / PostgreSQL)"]
    Exec["paginateOffset() / paginateCursor()\n(hasToManyJoin check + timeoutMs + 57014 -> AppException)"]
    Sort["applyAllowlistedSort()\n(mode-aware property vs column + typed tie-breaker)"]
  end

  Ctrl --> DTOs
  Ctrl --> Svc
  Svc --> Repo
  Repo --> Exec
  Exec --> Sort
  Exec --> Codec
  Repo -->|"Paginated<Entity>"| Svc
  Svc -->|"Paginated<ResponseDto>"| Ctrl
  Ctrl -->|"ResponseInterceptor (instanceof Paginated)"| Types
```

### Layer Responsibilities
1. **`src/common/pagination/`** (Zero TypeORM imports; pure TypeScript + `class-validator` + `@nestjs/swagger`):
   - Query DTOs (`LimitQueryDto`, `OffsetPaginationQueryDto`, `CursorPaginationQueryDto`, `SortQueryDto`).
   - **Single canonical `Paginated<T>` class**, `OffsetPaginationMeta`, `CursorPaginationMeta`, and `PaginationMeta` union (`src/common/types/response.model.ts` **only re-exports** `Paginated` and `PaginationMeta` so `ResponseInterceptor`'s `instanceof Paginated` check always matches).
   - **Generic `CursorCodec`** (stateless base64url JSON encode/decode + structural/type validation + sort-binding check `{ s, d }`; no hard-coded UUIDv4 check inside the codec).
2. **`src/infrastructure/database/pagination/`** (TypeORM + PostgreSQL specific; zero `src/modules/` imports):
   - `paginateOffset(qb, options)` — enforces `page * limit <= MAX_OFFSET`, requires an active caller transaction (`entityManager.queryRunner?.isTransactionActive`) when `timeoutMs` is set (throws a programmer error otherwise), applies `statement_timeout` with success-path restore, translates SQLSTATE `57014` into `AppException.databaseTimeout()`, and executes `limit-offset` (via `column`) or `skip-take` (via `property`).
   - `paginateCursor(qb, { ..., hasToManyJoin: false })` — requires explicit `hasToManyJoin: false` (throws a programmer error if `true`), enforces `cursorSafe: true` on the resolved `SortColumnSpec`, injects per-sort-key `id`/`v` validators into `CursorCodec.decode()`, requires an active caller transaction when `timeoutMs` is set, executes `limit + 1` lookahead keyset queries using typed SQL casts (`valueType`, `tieBreakerType`) and UTC `to_char` for `timestamptz` via `getRawAndEntities()`, and translates SQLSTATE `57014` into `AppException.databaseTimeout()`.
   - `applyAllowlistedSort(qb, sort, allowlist, defaultSort, mode)` — validates `sortBy` against `SortColumnMap`, uses `spec.property` / `spec.tieBreakerProperty` in `skip-take` mode and `spec.column` / `spec.tieBreakerColumn` in `limit-offset` and `cursor` modes, applies the endpoint's default `sortOrder`, and appends the deterministic tie-breaker.
3. **Feature Modules (`src/modules/...`)**:
   - Own domain filters, authorization (`RolesGuard`), and Entity -> ResponseDto mapping (`Paginated.map()`).

---

## 6. Proposed Folder Structure

```text
src/
├── common/
│   ├── decorators/
│   │   └── validations/
│   │       └── mutually-exclusive.decorator.ts # Property decorator built with registerDecorator (modeled on second-factor.decorator.ts)
│   ├── pagination/
│   │   ├── pagination.constants.ts             # DEFAULT_PAGE_LIMIT = 20, MAX_PAGE_LIMIT = 100, MAX_OFFSET = 10_000
│   │   ├── pagination.types.ts                 # Single Paginated<T> class, OffsetPaginationMeta, CursorPaginationMeta
│   │   ├── cursor.codec.ts                     # Generic encodeCursor / decodeCursor (with sort-binding { s, d })
│   │   ├── cursor.codec.spec.ts
│   │   └── dtos/
│   │       ├── limit-query.dto.ts              # Base DTO: limit (default 20, max 100)
│   │       ├── offset-pagination-query.dto.ts  # Extends LimitQueryDto + page
│   │       ├── cursor-pagination-query.dto.ts  # Extends LimitQueryDto + after, before (@MutuallyExclusive on before)
│   │       └── sort-query.dto.ts               # sortBy, sortOrder (no DTO default; applied per-endpoint)
│   ├── interceptors/
│   │   └── response.interceptor.ts             # Uses re-exported Paginated<T> from pagination.types.ts
│   ├── swagger/
│   │   ├── swagger-response.dto.ts             # OffsetPaginationMetaDto & CursorPaginationMetaDto
│   │   └── api-envelope.decorator.ts           # Add @ApiPaginatedResponse(Model, { type: 'offset' | 'cursor' })
│   └── types/
│       └── response.model.ts                   # Re-exports Paginated & PaginationMeta only (no second class, no Paginated.of)
│
└── infrastructure/
    └── database/
        ├── base.repository.ts                  # Optional thin convenience wrappers delegating to helpers
        └── pagination/
            ├── db-timeout.util.ts              # Detects PostgreSQL SQLSTATE 57014 -> AppException.databaseTimeout()
            ├── pagination-sort.helper.ts       # applyAllowlistedSort() + SortColumnSpec + SortColumnMap
            ├── offset-paginator.ts             # paginateOffset() (MAX_OFFSET guard + timeoutMs)
            ├── cursor-paginator.ts             # paginateCursor() (hasToManyJoin guard + keyset SQL + getRawAndEntities)
            ├── offset-paginator.spec.ts
            └── cursor-paginator.spec.ts
```

---

## 7. API Request and Response Contracts

All responses continue to flow through [`ResponseInterceptor`](../src/common/interceptors/response.interceptor.ts), preserving the standard envelope (`success`, `statusCode`, `message`, `data`, `meta`, `timestamp`, `path`, `requestId`).

### 7.1 Offset Pagination Contract

*(Illustrative Example — `GET /api/v1/users` is **not** part of Phase 6 implementation scope; `GET /api/v1/admin/auth-audit` is the real in-scope endpoint.)*

**Request:** `GET /api/v1/users?page=1&limit=20&sortBy=createdAt&sortOrder=DESC`

**Response (`200 OK`):**
```json
{
  "success": true,
  "statusCode": 200,
  "message": "Operation completed successfully.",
  "data": [],
  "meta": {
    "paginationType": "offset",
    "page": 1,
    "limit": 20,
    "totalItems": 150,
    "totalPages": 8,
    "hasNextPage": true,
    "hasPreviousPage": false
  },
  "timestamp": "2026-11-27T02:00:00.000Z",
  "path": "/api/v1/users?page=1&limit=20&sortBy=createdAt&sortOrder=DESC",
  "requestId": "550e8400-e29b-41d4-a716-446655440000"
}
```
- **Empty & Out-of-Range Pages:** When `totalItems = 0`, `totalPages = 0`, `hasNextPage = false`, and `hasPreviousPage = page > 1 && totalPages > 0`. When `page > totalPages` (within `page * limit <= MAX_OFFSET`), the endpoint returns **`200 OK`** with `data: []` (and `hasNextPage: false`).
- **Deep-Paging Constraint:** Offset endpoints cannot page past `MAX_OFFSET` (`page * limit > 10_000` returns `400 VALIDATION_FAILED`); large admin tables must rely on filters/search.

### 7.2 Cursor Pagination Contract

**Request (Initial / Forward):** `GET /api/v1/admin/auth-audit?limit=20&after=<encoded-cursor>`  
**Request (Backward):** `GET /api/v1/admin/auth-audit?limit=20&before=<encoded-cursor>`

**Response (`200 OK`):**
```json
{
  "success": true,
  "statusCode": 200,
  "message": "Authentication audit logs retrieved successfully.",
  "data": [],
  "meta": {
    "paginationType": "cursor",
    "limit": 20,
    "nextCursor": "eyJ2IjoiMjAyNi0xMS0yN1QwMTowMDowMC4xMjM0NTZaIiwiaWQiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEiLCJzIjoiY3JlYXRlZEF0IiwiZCI6IkRFU0MifQ",
    "previousCursor": null,
    "hasNextPage": true,
    "hasPreviousPage": false
  },
  "timestamp": "2026-11-27T02:00:00.000Z",
  "path": "/api/v1/admin/auth-audit?limit=20&after=...",
  "requestId": "550e8400-e29b-41d4-a716-446655440000"
}
```

### 7.3 Contract Evolution Note (`PaginationMeta`)
The existing unused `PaginationMeta` in `src/common/types/response.model.ts` uses `hasNext` / `hasPrev` without `paginationType`, and `Paginated.of(...)` is removed. Because **zero** controllers currently return `Paginated<T>`, replacing `response.model.ts`'s local definitions with re-exports from `src/common/pagination/pagination.types.ts` is **non-breaking**.

---

## 8. TypeScript Interfaces and DTO Examples

### 8.1 Core Types & Generic Cursor Codec (`src/common/pagination/`)

```typescript
// pagination.types.ts (ONLY place Paginated<T> is defined)
export type SortDirection = 'ASC' | 'DESC';

export interface OffsetPaginationMeta {
  paginationType: 'offset';
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface CursorPaginationMeta {
  paginationType: 'cursor';
  limit: number;
  nextCursor: string | null;
  previousCursor: string | null;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export type PaginationMeta = OffsetPaginationMeta | CursorPaginationMeta;

export class Paginated<T> {
  constructor(
    public readonly items: T[],
    public readonly meta: PaginationMeta,
  ) {}

  map<U>(mapper: (item: T) => U): Paginated<U> {
    return new Paginated<U>(this.items.map(mapper), this.meta);
  }

  static offset<T>(
    items: T[],
    page: number,
    limit: number,
    totalItems: number,
  ): Paginated<T> {
    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
    return new Paginated<T>(items, {
      paginationType: 'offset',
      page,
      limit,
      totalItems,
      totalPages,
      hasNextPage: page < totalPages,
      hasPreviousPage: page > 1 && totalPages > 0,
    });
  }

  static cursor<T>(
    items: T[],
    params: Omit<CursorPaginationMeta, 'paginationType'>,
  ): Paginated<T> {
    return new Paginated<T>(items, {
      paginationType: 'cursor',
      ...params,
    });
  }
}
```

```typescript
// cursor.codec.ts (Generic — no hard-coded UUID check; validates structure & sort binding)
export interface CursorPayload {
  v: string; // Sort column value (e.g. UTC microsecond ISO timestamp)
  id: string; // Tie-breaker primary key
  s: string; // Bound sort key (e.g. 'createdAt')
  d: SortDirection; // Client-requested sort direction ('ASC' | 'DESC'), NEVER flipped for `before`
}

export interface CursorDecodeOptions {
  sortKey: string;
  direction: SortDirection;
  field: 'after' | 'before';
  validateValue?: (value: string) => boolean;
  validateId?: (id: string) => boolean;
}
```
- `CursorCodec.decode(token, expected)` decodes base64url JSON, verifies `{ v, id, s, d }` types are non-empty strings, verifies `s === expected.sortKey` and `d === expected.direction` (the client-requested direction), and runs optional `expected.validateValue(v)` / `expected.validateId(id)` callbacks injected by the calling executor. Any failure throws `AppException.validationFailed([{ field: expected.field, message: 'validation.cursor.invalid' }])`.

### 8.2 Request Query DTOs (`src/common/pagination/dtos/`)

*(Note: `CustomValidationPipe` enables `enableImplicitConversion: true`, so redundant `@Type(() => Number)` decorators are omitted. `@MutuallyExclusive` is a property decorator built with `registerDecorator`—since `class-validator` has no class-level constraints—applied on `before` referencing `after`, modeled on [`second-factor.decorator.ts`](../src/common/decorators/validations/second-factor.decorator.ts).)*

```typescript
// limit-query.dto.ts
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from '../pagination.constants.js';

export class LimitQueryDto {
  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: MAX_PAGE_LIMIT,
    default: DEFAULT_PAGE_LIMIT,
    example: 20,
  })
  @IsInt({ message: 'validation.limit.invalid' })
  @Min(1, { message: 'validation.limit.invalid' })
  @Max(MAX_PAGE_LIMIT, { message: 'validation.limit.invalid' })
  limit: number = DEFAULT_PAGE_LIMIT;
}
```

```typescript
// offset-pagination-query.dto.ts
export class OffsetPaginationQueryDto extends LimitQueryDto {
  @ApiPropertyOptional({ type: Number, minimum: 1, default: 1, example: 1 })
  @IsInt({ message: 'validation.page.invalid' })
  @Min(1, { message: 'validation.page.invalid' })
  page: number = 1;
}
```

```typescript
// cursor-pagination-query.dto.ts
export class CursorPaginationQueryDto extends LimitQueryDto {
  @ApiPropertyOptional({ description: 'Opaque cursor for forward pagination.' })
  @IsOptional()
  @IsString({ message: 'validation.after.invalid' })
  @MaxLength(MAX_CURSOR_LENGTH, { message: 'validation.after.invalid' })
  after?: string;

  @ApiPropertyOptional({ description: 'Opaque cursor for backward pagination.' })
  @IsOptional()
  @IsString({ message: 'validation.before.invalid' })
  @MaxLength(MAX_CURSOR_LENGTH, { message: 'validation.before.invalid' })
  @MutuallyExclusive('after', { message: 'validation.cursor.exclusive' })
  before?: string;
}
```

```typescript
// sort-query.dto.ts (sortOrder default is applied per-endpoint in applyAllowlistedSort, not here)
export class SortQueryDto {
  @ApiPropertyOptional({ type: String, example: 'createdAt' })
  @IsOptional()
  @IsString({ message: 'validation.sortBy.invalid' })
  @MaxLength(64, { message: 'validation.sortBy.invalid' })
  sortBy?: string;

  @ApiPropertyOptional({ enum: ['ASC', 'DESC'] })
  @IsOptional()
  @IsIn(['ASC', 'DESC'], { message: 'validation.sortOrder.invalid' })
  sortOrder?: SortDirection;
}
```

---

## 9. TypeORM and PostgreSQL Implementation Approach

### 9.1 `skip` / `take` vs. `offset` / `limit`
- **Flat queries (`mode: 'limit-offset'`, default):** `.offset((page - 1) * limit).limit(limit)` maps directly to PostgreSQL `OFFSET $1 LIMIT $2`, and `applyAllowlistedSort` uses `spec.column` / `spec.tieBreakerColumn`.
- **To-many joined queries (`mode: 'skip-take'`):** `.skip()` / `.take()` is required so TypeORM paginates distinct parent IDs, and `applyAllowlistedSort` uses `spec.property` / `spec.tieBreakerProperty` (which TypeORM requires for `skip`/`take` subqueries and joins).
- **Deep-Offset Cap (`NFR-06`):** Before executing SQL, `paginateOffset()` checks `page * limit > MAX_OFFSET` (`10_000`) and throws `AppException.validationFailed([{ field: 'page', message: 'validation.page.invalid' }])`.

### 9.2 `findAndCount` & Expensive `COUNT(*)` Mitigation
- **Cursor pagination NEVER runs `COUNT(*)`.** It fetches `limit + 1` rows in a single query.
- **Offset pagination** runs `qb.getManyAndCount()`, bounded by `timeoutMs` (`statement_timeout`) when configured.

### 9.3 Keyset Query Conditions & Bidirectional Navigation Truth Table

| Direction | `hasNextPage` | `hasPreviousPage` | `nextCursor` | `previousCursor` |
|---|---|---|---|---|
| **Forward (`after` or initial)** | extra row fetched (`rows.length > limit`) | `Boolean(after)` | last item if `hasNextPage` else `null` | first item if `hasPreviousPage` else `null` |
| **Backward (`before`)** | `Boolean(before)` | extra row fetched (`rows.length > limit`) | last item if `hasNextPage` else `null` | first item if `hasPreviousPage` else `null` |

**Generic Keyset SQL (`DESC` example; casts come dynamically from `spec.valueType` and `spec.tieBreakerType`):**
```sql
WHERE (<spec.column>, <spec.tieBreakerColumn>) < (:cursorVal::<spec.valueType>, :cursorTie::<spec.tieBreakerType>)
ORDER BY <spec.column> DESC, <spec.tieBreakerColumn> DESC
LIMIT :limitPlusOne;
```

**Pseudo-algorithm (for client-requested direction `d = 'DESC'`; `ASC` flips `<` and `>`):**
1. Validate `spec.cursorSafe === true` and `options.hasToManyJoin === false`; decode `after` or `before` with `CursorCodec.decode(token, { sortKey, direction: d, field, validateValue, validateId })`.
2. **Forward (`after` or none):** Apply `WHERE (col, tie) < (:v::<valueType>, :id::<tieBreakerType>)` (if `after`), `ORDER BY col DESC, tie DESC`, `LIMIT limit + 1`. Slice `items = rows.slice(0, limit)`. Set `hasNextPage = rows.length > limit`, `hasPreviousPage = Boolean(after)`.
3. **Backward (`before`):** Internally flip the operator and `ORDER BY` (`WHERE (col, tie) > (:v::<valueType>, :id::<tieBreakerType>)`, `ORDER BY col ASC, tie ASC`, `LIMIT limit + 1`). Slice `items = rows.slice(0, limit).reverse()` to restore the client's `DESC` order. Set `hasPreviousPage = rows.length > limit`, `hasNextPage = Boolean(before)`.
4. **Cursor Direction Invariant (`d`):** Cursors encoded for `nextCursor` and `previousCursor` **always store `d` as the direction requested by the client** (never the internally flipped `before` direction), so both forward and backward tokens can be reused seamlessly in the same view.
5. **Empty slice edge case:** If `items.length === 0`, both `nextCursor` and `previousCursor` are `null`.

### 9.4 Explicit Flat-Query Contract, `getRawAndEntities()`, & `timestamptz`/`text` Rules
1. **Explicit Flat-Query Contract:** `paginateCursor(qb, { ..., hasToManyJoin: false })` accepts an explicit `hasToManyJoin: boolean` option (rather than inspecting internal TypeORM `qb.expressionMap.joinAttributes`). Calling repositories are responsible for passing `hasToManyJoin`; if `true` is passed, `paginateCursor` throws a programmer error immediately.
2. **1-to-1 Raw/Entity Pairing & `timestamptz` Precision:** When `spec.valueType === 'timestamptz'`, `paginateCursor()` selects:
   ```sql
   to_char(<spec.column> AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
   ```
   and executes `qb.getRawAndEntities()`. Because flat queries have no to-many joins, `raw` rows and `entities` pair 1-to-1 by array index; **both `raw` and `entities` must have the exact same `limit + 1` slice and `before` `.reverse()` applied identically**. Cursor `v` is read from `raw[i].cursor_ts`—**the JS entity `Date` is never used to construct cursor timestamps**. (For `integer` / `text` `valueType`, `to_char` is omitted and `String(rawOrEntityValue)` is used directly.)
3. **`text` Collation Rule:** Keyset comparisons on `text` depend on index collation. Any `text` sort marked `cursorSafe: true` **must** have an index with the same collation as the query; the default for `text` specs is `cursorSafe: false`.
4. **Nullable Sort Columns:** Cursor keyset comparisons break on `NULL`s (`NULL < x` is `UNKNOWN`). Cursor pagination is restricted strictly to `NOT NULL` composite-indexed columns (`cursorSafe: true`).

### 9.5 Transaction Consistency & Non-Leaking `statement_timeout`
- **Caller-Owned Transaction & Non-Leaking `statement_timeout`:** Both `paginateOffset()` and `paginateCursor()` accept `timeoutMs?: number` and optional `entityManager?: EntityManager`. The calling repository owns the transaction (via `TransactionService`); the executor never opens its own transaction.
  - **When `timeoutMs` is set:** The executor **requires** an active caller transaction (`entityManager?.queryRunner?.isTransactionActive === true`); otherwise it throws a programmer error immediately.
  - **Inside the active caller transaction:**
    1. Read `current_setting('statement_timeout')`.
    2. Apply `SELECT set_config('statement_timeout', $1, true)`.
    3. Run the paginated query.
    4. **On the success path only**, restore the previous `statement_timeout` via `SELECT set_config('statement_timeout', $1, true)`.
    5. **If the query fails**, do **not** attempt a `set_config` restore in `finally`—PostgreSQL places any failed transaction into the aborted state (`25P02`), so further statements would fail with `25P02` and could mask the real error. Instead, the executor translates `57014` into `AppException.databaseTimeout()` and rethrows; the caller must roll back the transaction.
  - **Documented Decision:** *No `SAVEPOINT`; caller rolls back on timeout.* Using a `SAVEPOINT` per timed read adds unnecessary round-trip and lifecycle complexity for read queries.
- **SQLSTATE `57014` Translation Outside `AllExceptionFilter`:** TypeORM `QueryFailedError` handling does **not** belong in `AllExceptionFilter`. `db-timeout.util.ts` inside `src/infrastructure/database/pagination/` catches `QueryFailedError` with PostgreSQL `code === '57014'` (`query_canceled`) and throws `AppException.databaseTimeout()` (defaulting to HTTP **`503 SERVICE_UNAVAILABLE`** with `retryAfterMs` and `error.databaseTimeout` so `AllExceptionFilter` emits `Retry-After`).

---

## 10. Sorting and Filtering Integration

```typescript
export interface SortColumnSpec {
  property: string; // ORM property path -> orderBy (required for skip/take)
  column: string;   // DB column -> to_char / keyset WHERE / limit-offset
  cursorSafe: boolean;
  valueType: 'timestamptz' | 'integer' | 'text';
  tieBreakerProperty: string;
  tieBreakerColumn: string;
  tieBreakerType: 'uuid' | 'integer';
}

export type SortColumnMap = Readonly<Record<string, SortColumnSpec>>;

// Verified against AuthAuditLogEntity properties & columns:
export const AUTH_AUDIT_SORT_COLUMNS: SortColumnMap = {
  createdAt: {
    property: 'audit.createdAt',
    column: 'audit.created_at',
    cursorSafe: true,
    valueType: 'timestamptz',
    tieBreakerProperty: 'audit.id',
    tieBreakerColumn: 'audit.id',
    tieBreakerType: 'uuid',
  },
  eventType: {
    property: 'audit.eventType',
    column: 'audit.event_type',
    cursorSafe: false, // Offset-only (no (event_type, id) index; text collation rule)
    valueType: 'text',
    tieBreakerProperty: 'audit.id',
    tieBreakerColumn: 'audit.id',
    tieBreakerType: 'uuid',
  },
  severity: {
    property: 'audit.severity',
    column: 'audit.severity',
    cursorSafe: false, // Offset-only (text collation rule)
    valueType: 'text',
    tieBreakerProperty: 'audit.id',
    tieBreakerColumn: 'audit.id',
    tieBreakerType: 'uuid',
  },
};
```

- **Safe Sorting Rules:**
  1. `applyAllowlistedSort(qb, sort, allowlist, defaultSort, mode)` resolves `sortKey = sort.sortBy ?? defaultSort.sortKey` and `direction = sort.sortOrder ?? defaultSort.direction`.
  2. Unknown `sortBy` keys throw `AppException.validationFailed([{ field: 'sortBy', message: 'validation.sortBy.invalid' }])`.
  3. **Mode-Aware Field Selection:** Uses `spec.property` + `spec.tieBreakerProperty` in `skip-take` mode, and `spec.column` + `spec.tieBreakerColumn` in `limit-offset` and `cursor` modes.
  4. **Cursor Safety Enforcement:** When `paginateCursor()` runs, both `applyAllowlistedSort` and `paginateCursor` verify `spec.cursorSafe === true` (and `text` specs default to `cursorSafe: false` unless backed by a matching-collation index); otherwise they throw `400 VALIDATION_FAILED` (`validation.sortBy.invalid`). In Phase 6C, the `auth-audit` cursor endpoint is fixed to `createdAt`.
- **Independent Filtering:** Modules compose their own filter DTOs (e.g., `IntersectionType(CursorPaginationQueryDto, AuthAuditFilterQueryDto)`) and apply `qb.andWhere(...)` before invoking the pagination executor.

---

## 11. Security and Validation

| Threat / Validation Vector | Control & Implementation Rule |
|---|---|
| **SQL Injection via `sortBy` / `sortOrder`** | Strict `SortColumnMap` allowlist lookup + `IsIn(['ASC', 'DESC'])`; raw client strings never reach `ORDER BY`. |
| **Memory Exhaustion / Scraping (`limit=1000000`)** | `@Max(100)` (`MAX_PAGE_LIMIT = 100`) + `@Min(1)` + `@IsInt()` via `LimitQueryDto`. |
| **Deep Offset DoS (`page=1000000`)** | `NFR-06`: `page * limit <= MAX_OFFSET` (`10_000`) enforced in `paginateOffset()` (`400 validation.page.invalid`), plus `timeoutMs` (`statement_timeout` -> `503` + `Retry-After`). |
| **Cross-Sort Cursor Replay (`sortBy=A` -> `sortBy=B`)** | Cursor payload binds `{ s, d }`; `CursorCodec.decode()` rejects mismatches with `400 validation.cursor.invalid`. |
| **Non-Indexed / Non-Collation-Safe Cursor Sort** | `cursorSafe: false` columns are rejected on cursor endpoints (`400 validation.sortBy.invalid`). |
| **Malformed Cursor** | `CursorCodec.decode()` validates base64url + JSON structure + executor-injected `validateId`/`validateValue` (`400 validation.cursor.invalid`). |
| **Ambiguous Navigation (`after` + `before`)** | `@MutuallyExclusive('after', { message: 'validation.cursor.exclusive' })` on `before` rejects dual cursors (`400`). |
| **Sensitive Header / Cache Leakage** | `installAuthNoStoreHook` continues enforcing `Cache-Control: no-store` on `/auth`, `/sessions`, `/users`, and `/admin` routes. |

**Required i18n Keys in BOTH `src/i18n/en/` and `src/i18n/ar/`:**
- `validation.json` (8 keys): `validation.page.invalid` *(exists)*, `validation.limit.invalid`, `validation.after.invalid`, `validation.before.invalid`, `validation.cursor.invalid`, `validation.cursor.exclusive`, `validation.sortBy.invalid`, `validation.sortOrder.invalid`.
  *(Implementation Note: [`CustomValidationPipe`](../src/common/pipes/custom-validation.pipe.ts) and [`AllExceptionFilter`](../src/common/filters/all-exception.filter.ts) currently match `/^validation\.[A-Za-z0-9_]+\.invalid$/`; widen that regex to `/^validation\.[A-Za-z0-9_.]+\.(?:invalid|exclusive)$/` so `validation.cursor.exclusive` translates cleanly.)*
- `error.json`: dedicated `error.databaseTimeout` key in both `en` and `ar`.

---

## 12. Performance and Indexing Considerations

1. **Composite Index Alignment:** Every keyset predicate `("created_at", "id") < ($1, $2)` requires a matching composite index:
   - `auth_audit_logs`: **Already exists** (`auth_audit_logs_created_at_idx` on `("created_at", "id")` and `auth_audit_logs_user_created_idx` on `("user_id", "created_at", "id")` in [`auth-audit-log.entity.ts`](../src/modules/iam/auth-audit/entities/auth-audit-log.entity.ts)).
   - **Known Limitation (Selective Filters on Cursor Endpoints):** A cursor query on `createdAt` combined with a selective filter that has no matching composite index (e.g., `eventType`) walks `auth_audit_logs_created_at_idx` and filters rows on the fly, which can become a long scan; `timeoutMs` (`statement_timeout`) is the protection. Add `(event_type, created_at, id)` only if `eventType` filtering becomes a primary UI path (`UQ-05`); otherwise accept this limitation.
   - `user_sessions` (only if pagination is later adopted per S8): currently has `user_sessions_user_active_created_idx` on `("user_id", "created_at")` **without `id`**; adopting cursor pagination on sessions would require adding a new partial composite index `("user_id", "created_at", "id") WHERE "revoked_at" IS NULL`.
   - Future SaaS tables (`users`, `tenants`, `usage_records`, `notifications`): add `("created_at", "id")` (and tenant-scoped composites) via TypeORM migrations.
2. **Index Scan Verification:** Verify keyset queries against `10,000+` rows using PostgreSQL `EXPLAIN (FORMAT JSON)` to confirm `Index Scan` / `Index Scan Backward` with **zero top-level `Sort` node**.

---

## 13. Testing Strategy

### 13.1 Unit Tests (`*.spec.ts`)
- **DTO Validation:** `page < 1`, `limit < 1`, `limit > 100`, non-integer `page`/`limit`, invalid `sortOrder`, unknown `sortBy`, simultaneous `after` + `before` (`validation.cursor.exclusive`).
- **Generic `CursorCodec`:** Round-trip `{ v, id, s, d }`, microsecond UTC timestamp preservation, corrupted base64url, injected `validateId`/`validateValue` failure, **cursor from `sortBy=A` reused with `sortBy=B` -> `400`**, **cursor produced from a `before` page decodes successfully with the client's original direction `d`**.
- **`Paginated` & `applyAllowlistedSort`:** Empty dataset (`totalItems = 0`, `totalPages = 0`), `page * limit > MAX_OFFSET` -> `400`, `cursorSafe: false` rejection on cursor queries -> `400`, mode-aware `property` vs `column` selection, deterministic tie-breaker injection.
- **`paginateOffset` / `paginateCursor`:** `limit + 1` slicing (paired identically across raw & entities), **backward (`before`) slice reversal order and `hasNextPage` correctness**, programmer error when `hasToManyJoin: true` is passed to `paginateCursor`, programmer error when `timeoutMs` is passed without an active transaction (`!entityManager?.queryRunner?.isTransactionActive`), `nextCursor`/`previousCursor` nullability, SQLSTATE `57014` translation -> `AppException.databaseTimeout()`.

### 13.2 PostgreSQL & HTTP Integration / E2E Tests (`test/*.int-spec.ts`)
- **`Paginated` through `ResponseInterceptor` E2E:** Verify `instanceof Paginated` succeeds and emits the full `{ success, statusCode, message, data, meta, timestamp, path, requestId }` envelope.
- **Bilingual `validation.cursor.exclusive` E2E:** Verify `after` + `before` together translates `validation.cursor.exclusive` in both `en` and `ar` (`Accept-Language: en` / `ar`).
- **Identical Microsecond Timestamps:** Seed rows with identical `created_at` (and rows differing only by microseconds) to prove zero skipped/duplicated rows.
- **Concurrent Inserts During Paging:** Insert new rows mid-cursor-traversal and verify zero skipped/duplicated items across pages.
- **Forward & Backward Round-Trip:** `after` -> last page -> `before` -> first page parity.
- **`statement_timeout` Non-Leakage:** After a timed pagination call (`timeoutMs`) inside a larger caller transaction, a subsequent statement in the same transaction is **not** subject to `timeoutMs`.
- **Aborted Transaction `57014` Surfacing:** `57014` inside a caller transaction surfaces `AppException.databaseTimeout()` (not masked by `25P02` from a failed restore).
- **SQLSTATE `57014` End-to-End:** Trigger `statement_timeout` against PostgreSQL and verify HTTP **`503`** + **`Retry-After`** header.
- **Large Dataset (`10k` rows):** `EXPLAIN (FORMAT JSON)` verifying index scan without top-level `Sort` node.

---

## 14. Step-by-Step Implementation Phases

### Phase 6A — Common Pagination Contracts, DTOs, Generic Codec & i18n
- **Objective:** Establish single `Paginated<T>` class (removing `Paginated.of()`), `PaginationMeta` union, `LimitQueryDto` hierarchy, `@MutuallyExclusive`, sort-bound generic `CursorCodec`, i18n keys (`en`/`ar`), and `@ApiPaginatedResponse(Model, { type: 'offset' | 'cursor' })`.
- **Files to Create:** `src/common/decorators/validations/mutually-exclusive.decorator.ts`, `src/common/pagination/{pagination.constants.ts,pagination.types.ts,cursor.codec.ts,cursor.codec.spec.ts}`, `src/common/pagination/dtos/{limit-query.dto.ts,offset-pagination-query.dto.ts,cursor-pagination-query.dto.ts,sort-query.dto.ts}`.
- **Files to Modify:** `src/common/types/response.model.ts` (re-export `Paginated` and `PaginationMeta` only; `git grep -n "Paginated\.of" src test` confirmed zero call sites exist in `src/` or `test/`), `src/common/exceptions/app.exception.ts` (`databaseTimeout`), `src/common/pipes/custom-validation.pipe.ts` & `src/common/filters/all-exception.filter.ts` (regex for `validation.cursor.exclusive`), `src/common/swagger/{swagger-response.dto.ts,api-envelope.decorator.ts}` (`@ApiPaginatedResponse(Model, { type: 'offset' | 'cursor' })`), `src/i18n/{en,ar}/{validation,error}.json`.
- **Dependencies:** None.
- **Acceptance Criteria:** `CursorCodec`, DTO, and `i18n.module.spec.ts` unit tests pass; `npm run build` and `npm test` green.

### Phase 6B — Database Executors, `MAX_OFFSET`, & `57014` Translation
- **Objective:** Implement `paginateOffset()` (`MAX_OFFSET` guard + `timeoutMs` success-path restore), `paginateCursor()` (explicit `hasToManyJoin: false` check, UTC `to_char` for `timestamptz` via `getRawAndEntities()`, typed casts from `SortColumnSpec`, `cursorSafe` check), `applyAllowlistedSort()` (mode-aware `property` vs `column`), and `db-timeout.util.ts` (`57014` -> `503`).
- **Files to Create:** `src/infrastructure/database/pagination/{db-timeout.util.ts,pagination-sort.helper.ts,offset-paginator.ts,cursor-paginator.ts,offset-paginator.spec.ts,cursor-paginator.spec.ts}`.
- **Files to Modify:** `src/infrastructure/database/base.repository.ts` (optional thin helpers).
- **Dependencies:** Phase 6A.
- **Acceptance Criteria:** Unit & integration tests for `MAX_OFFSET`, `statement_timeout` non-leakage, `57014` without `25P02` masking, `503` + `Retry-After`, and `ResponseInterceptor` `Paginated` E2E pass; `0` circular dependencies.

### Phase 6C — `AuthAuditModule` Adoption (`GET /api/v1/admin/auth-audit` In Place)
- **Objective:** Convert `GET /api/v1/admin/auth-audit` **in place** to Cursor + Filter pagination (fixed to `createdAt` cursor sort, `hasToManyJoin: false`), without modifying `API_PREFIX`, `setGlobalPrefix`, or enabling versioning. Update `docs/frontend/features/admin-auth-audit.md`, `openapi.json`, and `test/admin-auth-audit.int-spec.ts` in the same PR.
- **Files to Create:** `src/modules/iam/auth-audit/dtos/list-auth-audit-query.dto.ts`.
- **Files to Modify:** `auth-audit-log.repository.ts`, `auth-audit.service.ts`, `auth-audit.controller.ts`, `test/admin-auth-audit.int-spec.ts`, `openapi.json` (`npm run openapi:export`), `docs/frontend/features/admin-auth-audit.md`.
- **Dependencies:** Phase 6B.
- **Acceptance Criteria:** Existing `auth-audit` tests are updated to the paginated shape and pass (forward/backward cursor, concurrent inserts, `EXPLAIN` index scan, and `swagger.spec.ts`).

### Phase 6D — Reusability Across Future SaaS Modules
- **Objective:** Standard adoption pattern for future modules:
  - **Offset:** `Users` (Admin), `Tenants`, `Plans`, `Subscriptions`, `Features`.
  - **Cursor/Keyset:** `UsageRecords`, `Notifications`.
  - **Sessions (Optional):** Marked **pagination optional** (bounded per-user active list); if ever paginated, add composite index `("user_id", "created_at", "id") WHERE "revoked_at" IS NULL`.

---

## 15. Acceptance Criteria

1. Single `Paginated<T>` class passes `instanceof Paginated` through `ResponseInterceptor` in E2E tests.
2. Cursor payload binds `{ s, d }` (client-requested direction); cross-sort cursor reuse (`sortBy=A` -> `sortBy=B`) fails with `400 validation.cursor.invalid`.
3. `cursorSafe: false` columns are rejected on cursor queries with `400 validation.sortBy.invalid`, and `text` sorts default to `cursorSafe: false`.
4. Microsecond `timestamptz` cursors use UTC `to_char(..., 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` via `getRawAndEntities()`, never JS `Date`, and `paginateCursor()` requires `hasToManyJoin: false`.
5. Offset queries enforce `page * limit <= MAX_OFFSET` (`400 validation.page.invalid`) and return `200` with `data: []` when `page > totalPages`.
6. SQLSTATE `57014` is translated in infrastructure executors into `AppException.databaseTimeout()` (`503` + `Retry-After` + `error.databaseTimeout`), keeping `AllExceptionFilter` free of TypeORM coupling; `timeoutMs` requires an active caller transaction (throws a programmer error otherwise) and restores `statement_timeout` on the success path only so `57014` is never masked by `25P02`.
7. All 8 validation keys + `error.databaseTimeout` exist in both `en` and `ar` i18n files and translate properly in E2E tests.
8. `GET /api/v1/admin/auth-audit` ships paginated cursor contracts in place, and `openapi.json`, `docs/frontend/features/admin-auth-audit.md`, `test/admin-auth-audit.int-spec.ts`, and `swagger.spec.ts` pass.

---

## 16. Risks, Assumptions, and Unresolved Decisions

| ID | Category | Description & Impact | Proposed Default / Mitigation |
|---|---|---|---|
| **R-01** | **Breaking Change Check** | Replacing `PaginationMeta` (`hasNext`/`hasPrev` -> `hasNextPage`/`hasPreviousPage` + `paginationType`) | **Safe:** Zero controllers currently return `Paginated<T>`; re-export from `response.model.ts`. |
| **R-02** | **Timestamp Precision** | JS `Date` truncates microseconds and `::text` depends on session `TimeZone` | Select `to_char(col AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` via `getRawAndEntities()` when `valueType === 'timestamptz'`. |
| **A-01** | **Opaque Cursor Format** | Stateless base64url JSON with strict structure + sort-binding validation | Optional HMAC signing can be added inside `CursorCodec` later without changing API contracts. |
| **UQ-01** | **Target Docs Path** | Request referenced `@[docs/implementation/phase-6-pagination.md]` and `docs/phase-6-pagination.md` | Refactored `docs/phase-6-pagination.md` in place; `docs/implementation/phase-6-pagination.md` left untouched. |
| **UQ-02** | **`auth-audit` Wire Change** | Converting `GET /api/v1/admin/auth-audit` from array to `Paginated<T>` | **Accepted:** `auth-audit` changes shape in place; update `docs/frontend/features/admin-auth-audit.md`, `openapi.json`, and `test/admin-auth-audit.int-spec.ts` in the same PR. |
| **UQ-03** | **DB Timeout Status Code** | HTTP status for PostgreSQL SQLSTATE `57014` (`statement_timeout`) | **Default (changeable):** `503 SERVICE_UNAVAILABLE` + `Retry-After` (instead of `504`, which implies an upstream HTTP gateway). |
| **UQ-04** | **`MAX_OFFSET` Threshold** | Maximum allowed `page * limit` on Offset endpoints | **Default (changeable):** `10_000` (`MAX_OFFSET = 10_000` in `pagination.constants.ts`); promote to `env.schema.ts` if per-environment tuning is needed. |
| **UQ-05** | **Audit Filter Composite Index** | Cursor queries filtering by `eventType` scan `auth_audit_logs_created_at_idx` | **Default (changeable):** Accept `timeoutMs` protection initially; add `(event_type, created_at, id)` only if `eventType` filtering is a primary UI path. |
