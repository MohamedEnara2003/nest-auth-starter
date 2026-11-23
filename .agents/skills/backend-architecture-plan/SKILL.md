---
name: backend-architecture-plan
description: >-
  Use this skill when designing a new subsystem, writing an implementation plan
  in docs/, or conducting an architectural review for nest-auth-starter. Enforces
  codebase-grounded verification, acyclic module boundaries, transaction and
  failure semantics, security threat modeling, and staged rollout plans.
---

# Backend Architecture Planning & Review (`nest-auth-starter`)

Follow this procedure when authoring a `docs/*-plan.md` specification or reviewing an existing architectural plan. Load [review-checklist.md](./references/review-checklist.md) when reviewing or hardening a plan.

## Steps

1. **Ground every claim in the actual repository first:**
   - Read the affected modules, `src/main.ts`, `src/app.module.ts`, `src/config/env.schema.ts`, `src/infrastructure/database/transaction.service.ts`, and relevant `test/*.int-spec.ts` files before proposing changes.
   - Reference symbols (e.g., `RefreshService.logout`, `AuthSessionIssuer.finalize`) rather than brittle line-number ranges.
   - Document verified codebase facts and concrete gaps before specifying the target design.

2. **Define clean, acyclic module boundaries:**
   - Draw a Mermaid module dependency graph verifying no circular imports between feature modules.
   - Keep infrastructure services (`DatabaseModule`, `CryptoModule`, `RedisModule`, `CommonModule`) free of feature-module imports; place cross-module event contracts in a neutral `src/common/events/` module.

3. **Specify data, transaction, and failure semantics explicitly:**
   - Define exact PostgreSQL schema, constraints, indexes, and migration reversibility (`schemaDiff.upQueries === []`).
   - Trace the exact lifecycle of every write: what commits atomically inside `TransactionService.runInTransaction`, what runs post-commit (Redis/cookies/mail/logs), what happens on rollback, and what happens if post-commit steps fail and compensate.
   - Never open a second DB connection or nest `runInTransaction` inside an active transaction scope.

4. **Specify read API contracts, pagination, and operational limits:**
   - Define auth, RBAC, throttling, `Cache-Control: no-store`, bounded date windows, query timeouts (`SET LOCAL statement_timeout`), and keyset pagination (preserving microsecond precision with `SET LOCAL DateStyle = 'ISO'` and `created_at::text`, never routing cursors through `new Date()`).
   - Document retention/pruning, multi-replica scaling, kill-switches, and data-subject erasure procedures.

5. **Write the security threat model and staged roadmap:**
   - Include a threat-to-mitigation table covering abuse, spoofing, PII/secret leakage, privilege boundaries, and fail-closed vs fail-open trade-offs.
   - Break execution into small, independently verifiable stages with explicit unit, repository integration, migration, and HTTP integration acceptance criteria.

6. **Run a consistency pass before finalizing:**
   - Verify enum counts, index counts, env var names/defaults, Mermaid diagrams, and test matrices agree across every section.
   - Run the architectural review checklist in [review-checklist.md](./references/review-checklist.md) and resolve all blockers and medium findings before starting implementation.
