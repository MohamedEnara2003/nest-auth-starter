import type { RequestContext } from '@common/context/request-context.interface.js';
import type { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';
import type { AuthAuditOutcome } from '../enums/auth-audit-outcome.enum.js';
import type { AuthAuditSeverity } from '../enums/auth-audit-severity.enum.js';
import type { AuditEventMap } from './auth-audit-event-map.interface.js';

export interface RecordAuditEventParams<
  T extends AuthAuditEventType = AuthAuditEventType,
> {
  eventType: T;
  outcome: AuthAuditOutcome;
  severity?: AuthAuditSeverity;
  userId?: string | null;
  actorId?: string | null;
  sessionId?: string | null;
  /** Raw email/identifier — normalized and HMAC-hashed by AuditContextEnricher; never stored raw. */
  identifier?: string | null;
  failureReason?: string | null;
  metadata?: AuditEventMap[T];
  /** Explicit CLS snapshot (used by async listeners); falls back to RequestContextService.get(). */
  context?: RequestContext;
  /** Optional explicit IP/UA/device overrides when invoked without an HTTP hook. */
  ipAddress?: string | null;
  userAgent?: string | null;
  deviceId?: string | null;
  requestId?: string | null;
}

export interface AppendAuthAuditLogInput {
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
  identifierHash: Buffer | null;
  pepperVersion: number | null;
  failureReason: string | null;
  metadata: Record<string, unknown>;
}

export interface PruneAuditLogsResult {
  nonCriticalDeleted: number;
  criticalDeleted: number;
  totalDeleted: number;
  batchesExecuted: number;
  hitMaxBatches: boolean;
}
