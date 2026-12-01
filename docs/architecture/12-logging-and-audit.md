# 12: Logging and Audit

## Contents
- [Operational logs vs audit records](#operational-logs-vs-audit-records)
- [Logger implementation and correlation IDs](#logger-implementation-and-correlation-ids)
- [Authentication audit system](#authentication-audit-system)
- [Health and readiness endpoints](#health-and-readiness-endpoints)

## Operational logs vs audit records

| Aspect | Operational logs (`AppLogger`) | Audit records (`auth_audit_logs`) |
|---|---|---|
| Purpose | Debugging, runtime diagnostics, alerting | Tamper-resistant security history & admin investigation |
| Storage | `stdout` JSON (plus optional `LOG_FILE_PATH` in prod via `LogFileWriterService`) | PostgreSQL `auth_audit_logs` table |
| Retention | Managed by log collector / container runtime | Managed by `AuthAuditMaintenanceService` (`AUDIT_LOG_RETENTION_DAYS=90`, `AUDIT_LOG_CRITICAL_RETENTION_DAYS=365`) |
| Immutability | Ephemeral stream | Enforced in DB by `auth_audit_logs_immutable_trg` and `auth_audit_logs_no_truncate_trg` |
| Failure impact | Best-effort | Async via `EventEmitter2`; failures are logged and never break the user request |

## Logger implementation and correlation IDs

- **Logger:** [AppLogger](../../src/common/logger/logger.service.ts) (`@Injectable({ scope: Scope.TRANSIENT })`) outputs structured JSON lines (`timestamp`, `level`, `context`, `message`, `requestId`, plus redacted metadata) and provides `securityEvent(event, context, level)`.
- **Redaction:** Every log message and context object passes through [redact.util.ts](../../src/common/utils/redact.util.ts). Never log raw JWTs, cookies, OTPs, recovery codes, passwords, or plaintext emails.
- **Correlation IDs:** [request-context.hook.ts](../../src/common/http/request-context.hook.ts) generates a server `UUIDv4` `requestId` on every request, echoes it in `X-Request-Id`, stores any valid incoming `X-Request-Id` UUID separately as `clientRequestId`, and binds `{ requestId, clientRequestId, ipAddress, userAgent, deviceId }` into `RequestContextService` (`nestjs-cls`) so services and audit listeners can read it anywhere in the async call chain.

## Authentication audit system

Implemented in `src/modules/iam/auth-audit/`:
- **Producer:** `AuthAuditService` emits `AUDIT_RECORD_EVENT` via `EventEmitter2` (typically inside `TransactionService.afterCommit`).
- **Consumer:** `AuthAuditListener` handles `AUDIT_RECORD_EVENT` and all 6 `SECURITY_EVENTS.*` (`@OnEvent(..., { async: true })`).
- **Enrichment & sanitization:**
  - `AuditContextEnricher` merges CLS `RequestContext` fields (`requestId`, `ipAddress`, `userAgent`, `deviceId`).
  - `AuditMetadataSanitizer` strips sensitive keys and enforces the `4096`-byte JSONB limit matching the PostgreSQL `CHECK` constraint.
- **Taxonomy:** `AuthAuditEventType` defines **37** event types across signup, login, 2FA, recovery codes, OAuth, refresh reuse, logout, sessions, password reset/change, step-up, email change, and account lifecycle. Outcomes: `success | failure | denied`. Severities: `info | warn | critical`.
- **Admin API:** `AuthAuditController` (`@AdminController('auth-audit')`) exposes cursor-paginated `GET /admin/auth-audit`, `GET /admin/auth-audit/:id`, and `SUPER_ADMIN`-only `DELETE /admin/auth-audit/:id` (with bounded `AUDIT_QUERY_TIMEOUT_MS`).

## Health and readiness endpoints

Implemented in [health.controller.ts](../../src/modules/health/health.controller.ts) and [health.service.ts](../../src/modules/health/health.service.ts) (all `@Public()`):
- `GET /api/v1/health` — liveness probe.
- `GET /api/v1/health/ready` — readiness probe executing `SELECT 1` on PostgreSQL and `PING` on Redis with bounded timeouts.
- `GET /api/v1/health/queues` — inspects BullMQ queue status via `QueueHealthService` (`degraded` if paused or failed jobs > 0).

**When to update this doc:** Whenever logging format, redaction rules, audit event types, retention policies, or health endpoints change.
