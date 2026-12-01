# Architecture Documentation: `nest-auth-starter`

This is the reference documentation for the starter's architecture. Every statement here was checked against the source code in the current working tree. Where the documentation and the code disagree, **the code wins**. Fix the doc when that happens (see [Maintenance](#maintenance)).

Agents should start at [`AGENTS.md`](../../AGENTS.md), then come here.

## Reading order

| # | Document | Read when |
|---|---|---|
| 01 | [Project context](01-project-context.md) | You need a first orientation |
| 02 | [Architecture overview](02-architecture-overview.md) | Before any non-trivial change |
| 03 | [Module structure](03-module-structure.md) | Deciding where a file goes |
| 04 | [Module boundaries and dependencies](04-module-boundaries-and-dependencies.md) | Adding imports between modules |
| 05 | [Module development guide](05-module-development-guide.md) | Creating a new feature module |
| 06 | [Database architecture](06-database-architecture.md) | Entities, migrations, transactions, pagination |
| 07 | [API design guidelines](07-api-design-guidelines.md) | Adding or changing endpoints |
| 08 | [Authentication and authorization](08-authentication-and-authorization.md) | Auth flows, guards, roles |
| 09 | [Security guidelines](09-security-guidelines.md) | Any security-sensitive change |
| 10 | [Configuration and environments](10-configuration-and-environments.md) | Env vars, Docker, startup checks |
| 11 | [Infrastructure: Redis, queues, events](11-infrastructure-redis-queues-events.md) | Redis keys, Lua, BullMQ, events, crons |
| 12 | [Logging and audit](12-logging-and-audit.md) | Logs, audit records, health |
| 13 | [Error handling and validation](13-error-handling-and-validation.md) | DTOs, exceptions, error envelope |
| 14 | [Testing strategy](14-testing-strategy.md) | Writing or running tests |
| 15 | [Code conventions](15-code-conventions.md) | Naming, imports, style |
| 16 | [Development workflow](16-development-workflow.md) | Step-by-step procedures per change type |
| 17 | [Architecture decisions and findings](17-architecture-decisions.md) | Why things are the way they are, and known issues |

Diagrams (Mermaid):
- [System architecture](diagrams/system-architecture.md)
- [Request lifecycle](diagrams/application-request-lifecycle.md)
- [Module dependency map](diagrams/module-dependency-map.md)
- [Authentication flows](diagrams/authentication-flow.md)
- [Database ER diagram](diagrams/database-architecture.md)

## Status labels

| Label | Meaning |
|---|---|
| **Implemented** | Exists in `src/` and is wired up |
| **Not implemented** | Absent. Don't assume it exists |
| **Requires verification** | Not fully confirmed from source. Check the code before relying on it |
| **Inferred rationale** | The reason for a decision is our interpretation. It isn't documented anywhere in the repo |

## Related agent skills

The workspace skills in `.agents/skills/` give procedural guidance. They complement these docs.
- `nestjs-auth-feature`: feature workflow and validation gates
- `typeorm-migration-workflow`: schema change procedure
- `backend-architecture-plan`: writing `docs/*-plan.md` design specs

Some skill files contain stale paths. They are listed in [17 § Findings](17-architecture-decisions.md#architecture-findings-and-recommendations). When a skill and these docs disagree, trust the source code.

## Maintenance

Update the affected docs **in the same change** that does any of the following:

| Change | Update |
|---|---|
| Add or remove a module, or change a module's `imports`/`exports` | 03, 04, `diagrams/module-dependency-map.md` |
| Change an auth, session, token or cookie flow | 08, 09, `diagrams/authentication-flow.md` |
| Add an entity, table, migration or index | 06, `diagrams/database-architecture.md` |
| Add infrastructure (new Redis prefix, queue, event, cron) | 11, `diagrams/system-architecture.md` |
| Add or rename an env var | 10 |
| Change API conventions, the envelope or pagination | 07, 13 |
| Change the global pipeline (hooks, guards, interceptors, filters) | 02, `diagrams/application-request-lifecycle.md`, `AGENTS.md` |
| Change test configs or CI gates | 14, 16 |
| Make a new architectural decision | 17 |
