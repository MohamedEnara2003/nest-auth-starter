import { Check, Column, Entity, Index } from 'typeorm';
import { AbstractCreatedEntity } from '@infrastructure/database/data-access/abstract.entity.js';
import { enumCheck } from '@infrastructure/database/data-access/enum-check.js';
import { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '../enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '../enums/auth-audit-severity.enum.js';

@Entity({ name: 'auth_audit_logs' })
@Index('auth_audit_logs_user_created_idx', ['userId', 'createdAt', 'id'], {
  where: '"user_id" IS NOT NULL',
})
@Index('auth_audit_logs_event_created_idx', ['eventType', 'createdAt'])
@Index('auth_audit_logs_created_at_idx', ['createdAt', 'id'])
@Index('auth_audit_logs_request_id_idx', ['requestId'], {
  where: '"request_id" IS NOT NULL',
})
@Index(
  'auth_audit_logs_identifier_created_idx',
  ['identifierHash', 'createdAt'],
  {
    where: '"identifier_hash" IS NOT NULL',
  },
)
@Check('auth_audit_logs_event_type_len', 'length("event_type") BETWEEN 1 AND 64')
@Check('auth_audit_logs_outcome_valid', enumCheck('outcome', AuthAuditOutcome))
@Check(
  'auth_audit_logs_severity_valid',
  enumCheck('severity', AuthAuditSeverity),
)
@Check(
  'auth_audit_logs_user_agent_len',
  '"user_agent" IS NULL OR char_length("user_agent") <= 512',
)
@Check(
  'auth_audit_logs_device_id_len',
  '"device_id" IS NULL OR length("device_id") <= 128',
)
@Check(
  'auth_audit_logs_identifier_hash_len',
  '"identifier_hash" IS NULL OR octet_length("identifier_hash") = 32',
)
@Check(
  'auth_audit_logs_identifier_pepper_pair',
  '("identifier_hash" IS NULL) = ("pepper_version" IS NULL) AND ("pepper_version" IS NULL OR "pepper_version" >= 1)',
)
@Check(
  'auth_audit_logs_failure_reason_len',
  '"failure_reason" IS NULL OR length("failure_reason") <= 64',
)
@Check(
  'auth_audit_logs_metadata_valid',
  `jsonb_typeof("metadata") = 'object' AND octet_length("metadata"::text) <= 4096`,
)
export class AuthAuditLogEntity extends AbstractCreatedEntity {
  @Column({ type: 'text', name: 'event_type' })
  eventType: AuthAuditEventType;

  @Column({ type: 'text' })
  outcome: AuthAuditOutcome;

  @Column({ type: 'text', default: AuthAuditSeverity.INFO })
  severity: AuthAuditSeverity;

  @Column({ type: 'uuid', name: 'user_id', nullable: true })
  userId: string | null;

  @Column({ type: 'uuid', name: 'actor_id', nullable: true })
  actorId: string | null;

  @Column({ type: 'uuid', name: 'session_id', nullable: true })
  sessionId: string | null;

  @Column({ type: 'uuid', name: 'request_id', nullable: true })
  requestId: string | null;

  @Column({ type: 'inet', name: 'ip_address', nullable: true })
  ipAddress: string | null;

  @Column({ type: 'text', name: 'user_agent', nullable: true })
  userAgent: string | null;

  @Column({ type: 'text', name: 'device_id', nullable: true })
  deviceId: string | null;

  @Column({ type: 'bytea', name: 'identifier_hash', nullable: true })
  identifierHash: Buffer | null;

  @Column({ type: 'smallint', name: 'pepper_version', nullable: true })
  pepperVersion: number | null;

  @Column({ type: 'text', name: 'failure_reason', nullable: true })
  failureReason: string | null;

  @Column({ type: 'jsonb', default: {} })
  metadata: Record<string, unknown>;
}
