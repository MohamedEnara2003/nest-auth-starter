---
name: backend-architecture-plan
description: >-
  Authors and reviews codebase-grounded architecture plans in docs/ for
  nest-auth-starter. Enforces verified repository facts, acyclic module
  boundaries, transaction and post-commit failure semantics, threat modeling,
  and staged rollout verification. Use when designing subsystems or reviewing
  docs/*-plan.md specifications in nest-auth-starter.
---

# Backend Architecture Planning & Review (`nest-auth-starter`)

Follow this procedure when authoring a `docs/*-plan.md` specification or reviewing an existing architectural plan in `nest-auth-starter`. Load [review-checklist.md](./references/review-checklist.md) when reviewing or hardening a plan.

## Steps

1. **Ground every claim in the actual repository first:**
   - Read the affected modules, `src/main.ts`, `src/app.module.ts`, `src/common/common.module.ts`, `src/config/env.schema.ts`, `src/infrastructure/database/transaction.service.ts`, and relevant `test/*.int-spec.ts` files before proposing changes.
   - Reference stable symbols (e.g., `RefreshService.logout`, `AuthSessionIssuer.finalize`) rather than brittle line numbers.
   - Distinguish **verified current repository behavior** from **proposed target changes** before specifying new designs.

2. **Define clean, acyclic module boundaries:**
   - Include a Mermaid module dependency graph verifying zero circular imports between feature modules.
   - Keep `src/infrastructure/` and `src/common/` free of feature-module imports; place shared event contracts in `src/common/events/` or leaf domain modules (such as `src/modules/iam/audit/events/`).

3. **Specify data, transaction, and failure semantics explicitly:**
   - Define exact PostgreSQL DDL, constraints, indexes, and migration reversibility (`schemaDiff.upQueries === []`).
   - Trace every write lifecycle: what commits atomically inside `TransactionService.runInTransaction`, what executes via `TransactionService.afterCommit` / `afterExit` (Redis fencing, cookies, mail, audit events), what happens on rollback, and how post-commit failures compensate.
   - Never open a second DB connection or nest `runInTransaction` inside an active transaction scope.

4. **Specify read API contracts, pagination, and operational limits:**
   - Define authentication, RBAC (`@Roles([...])` / `@AdminController`), `@AuthThrottle`, `Cache-Control: no-store`, bounded query timeouts (`SELECT set_config('statement_timeout', $1, true)` inside a transaction), and explicit error mappings (note if `AllExceptionFilter` or repository handling must be added for SQLSTATE `57014`).
   - When introducing cursor/keyset pagination, specify composite index alignment (`("created_at", "id")`), microsecond-safe cursor encoding (`SELECT set_config('DateStyle', 'ISO', true)` + verbatim `created_at::text`, avoiding `new Date()` millisecond truncation), and bounded filter windows.
   - Document retention/pruning (`FOR UPDATE SKIP LOCKED`), multi-replica safety, kill-switches, and data-subject erasure procedures.

5. **Write the security threat model and staged roadmap:**
   - Include a threat-to-mitigation table covering abuse, spoofing, CSRF/origin bypass, PII/secret leakage, privilege boundaries, and fail-closed vs fail-open trade-offs.
   - Break execution into small, independently verifiable stages with explicit unit, repository integration, migration, OpenAPI (`npm run openapi:export`), and HTTP integration acceptance criteria.

## Validation

Before finalizing any plan document:

1. Check cross-section consistency across enum counts, index names, env var names/defaults, Mermaid diagrams, `openapi.json` contracts, `docs/README.md` / `docs/frontend/` impacts, and test matrices.
2. Run every item in [review-checklist.md](./references/review-checklist.md) and resolve all blocker and medium findings before implementation begins.
