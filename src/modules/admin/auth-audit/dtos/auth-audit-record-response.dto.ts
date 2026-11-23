import { ApiProperty } from '@nestjs/swagger';
import type { AuthAuditLogEntity } from '@modules/audit/entities/auth-audit-log.entity.js';
import { AuthAuditEventType } from '@modules/audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/audit/enums/auth-audit-severity.enum.js';

export class AuthAuditRecordResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ enum: AuthAuditEventType })
  eventType: AuthAuditEventType;

  @ApiProperty({ enum: AuthAuditOutcome })
  outcome: AuthAuditOutcome;

  @ApiProperty({ enum: AuthAuditSeverity })
  severity: AuthAuditSeverity;

  @ApiProperty({ format: 'uuid', nullable: true })
  userId: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  actorId: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  sessionId: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  requestId: string | null;

  @ApiProperty({ nullable: true })
  ipAddress: string | null;

  @ApiProperty({ nullable: true })
  userAgent: string | null;

  @ApiProperty({ nullable: true })
  deviceId: string | null;

  @ApiProperty({ nullable: true })
  failureReason: string | null;

  @ApiProperty({ type: 'object', additionalProperties: true })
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
