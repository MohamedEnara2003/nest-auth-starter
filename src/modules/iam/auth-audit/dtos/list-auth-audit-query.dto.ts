import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';
import { CursorPaginationQueryDto } from '@common/pagination/dtos/cursor-pagination-query.dto.js';
import { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '../enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '../enums/auth-audit-severity.enum.js';

export class ListAuthAuditQueryDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({
    enum: AuthAuditEventType,
    enumName: 'AuthAuditEventType',
    description: 'Filter audit records by event type.',
  })
  @IsOptional()
  @IsEnum(AuthAuditEventType, { message: 'validation.invalid' })
  eventType?: AuthAuditEventType;

  @ApiPropertyOptional({
    enum: AuthAuditOutcome,
    enumName: 'AuthAuditOutcome',
    description: 'Filter audit records by outcome.',
  })
  @IsOptional()
  @IsEnum(AuthAuditOutcome, { message: 'validation.invalid' })
  outcome?: AuthAuditOutcome;

  @ApiPropertyOptional({
    enum: AuthAuditSeverity,
    enumName: 'AuthAuditSeverity',
    description: 'Filter audit records by severity.',
  })
  @IsOptional()
  @IsEnum(AuthAuditSeverity, { message: 'validation.invalid' })
  severity?: AuthAuditSeverity;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Filter audit records by target user UUIDv4.',
  })
  @IsOptional()
  @IsUUID('4', { message: 'validation.userId.invalid' })
  userId?: string;
}
