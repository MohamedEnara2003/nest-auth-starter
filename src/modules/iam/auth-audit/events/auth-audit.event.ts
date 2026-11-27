import type { RequestContext } from '@common/context/request-context.interface.js';
import type { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';
import type { RecordAuditEventParams } from '../interfaces/auth-audit.interface.js';

export const AUDIT_RECORD_EVENT = 'audit.record' as const;

export interface AuditRecordEventPayload<
  T extends AuthAuditEventType = AuthAuditEventType,
> {
  params: Omit<RecordAuditEventParams<T>, 'context'>;
  context: RequestContext | undefined;
}
