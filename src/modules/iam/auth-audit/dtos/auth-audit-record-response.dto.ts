import { ApiProperty } from '@nestjs/swagger';
import type { AuthAuditLogEntity } from '@modules/iam/auth-audit/entities/auth-audit-log.entity.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';

export class AuthAuditRecordResponseDto {
  @ApiProperty({
    description: 'Unique audit log record identifier (UUIDv4).',
    type: String,
    format: 'uuid',
    example: '11111111-1111-4111-8111-111111111111',
  })
  id: string;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the audit event was persisted.',
    type: String,
    format: 'date-time',
    example: '2026-11-24T13:50:00.000Z',
  })
  createdAt: Date;

  @ApiProperty({
    description: 'Categorized authentication or account security event type.',
    enum: AuthAuditEventType,
    enumName: 'AuthAuditEventType',
    example: AuthAuditEventType.LOGIN_SUCCESS,
  })
  eventType: AuthAuditEventType;

  @ApiProperty({
    description: 'Result outcome of the audited security operation.',
    enum: AuthAuditOutcome,
    enumName: 'AuthAuditOutcome',
    example: AuthAuditOutcome.SUCCESS,
  })
  outcome: AuthAuditOutcome;

  @ApiProperty({
    description:
      'Audit severity tier (`critical` records follow `AUDIT_LOG_CRITICAL_RETENTION_DAYS`, others follow `AUDIT_LOG_RETENTION_DAYS`).',
    enum: AuthAuditSeverity,
    enumName: 'AuthAuditSeverity',
    example: AuthAuditSeverity.INFO,
  })
  severity: AuthAuditSeverity;

  @ApiProperty({
    description: 'Target user UUIDv4 associated with the event, or `null` when unknown (for example failed login for an unknown identifier).',
    type: String,
    format: 'uuid',
    nullable: true,
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  userId: string | null;

  @ApiProperty({
    description: 'Initiating actor UUIDv4 when distinct or explicitly tracked, or `null`.',
    type: String,
    format: 'uuid',
    nullable: true,
    example: null,
  })
  actorId: string | null;

  @ApiProperty({
    description: 'Session UUIDv4 associated with the event, or `null` for pre-session events.',
    type: String,
    format: 'uuid',
    nullable: true,
    example: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  })
  sessionId: string | null;

  @ApiProperty({
    description: 'HTTP request correlation UUIDv4, or `null` for background/system jobs.',
    type: String,
    format: 'uuid',
    nullable: true,
    example: '3732c5ef-b303-4628-ada0-fc1e440414c5',
  })
  requestId: string | null;

  @ApiProperty({
    description: 'Normalized client IP address captured at event time, or `null`.',
    type: String,
    nullable: true,
    example: '203.0.113.42',
  })
  ipAddress: string | null;

  @ApiProperty({
    description: 'Truncated client `User-Agent` header (up to 512 chars), or `null`.',
    type: String,
    nullable: true,
    example: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0',
  })
  userAgent: string | null;

  @ApiProperty({
    description: 'Sanitized client device identifier (`X-Device-Id` / cookie), or `null`.',
    type: String,
    nullable: true,
    example: 'web-client-device-01',
  })
  deviceId: string | null;

  @ApiProperty({
    description: 'Machine-readable failure/denial reason code when `outcome` is `failure` or `denied`, otherwise `null`.',
    type: String,
    nullable: true,
    example: null,
  })
  failureReason: string | null;

  @ApiProperty({
    description:
      'Sanitized structured event metadata (sensitive keys redacted and payload capped at 3 KiB; `identifierHash` and `pepperVersion` are never exposed).',
    type: 'object',
    additionalProperties: true,
    example: { method: 'password', evictedSessionCount: 0 },
  })
  metadata: Record<string, unknown>;

  static fromEntity(entity: AuthAuditLogEntity): AuthAuditRecordResponseDto {
    const dto = new AuthAuditRecordResponseDto();
    dto.id = entity.id;
    dto.createdAt = entity.createdAt;
    dto.eventType = entity.eventType;
    dto.outcome = entity.outcome;
    dto.severity = entity.severity;
    dto.userId = entity.userId;
    dto.actorId = entity.actorId;
    dto.sessionId = entity.sessionId;
    dto.requestId = entity.requestId;
    dto.ipAddress = entity.ipAddress;
    dto.userAgent = entity.userAgent;
    dto.deviceId = entity.deviceId;
    dto.failureReason = entity.failureReason;
    dto.metadata = entity.metadata;
    return dto;
  }
}
