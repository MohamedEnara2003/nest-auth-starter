import { Injectable } from '@nestjs/common';
import { AppException } from '@common/exceptions/app.exception.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { AuthAuditLogRepository } from '@modules/audit/repositories/auth-audit-log.repository.js';
import { AuthAuditRecordResponseDto } from './dtos/auth-audit-record-response.dto.js';

@Injectable()
export class AdminAuthAuditService {
  constructor(
    private readonly authAuditLogRepository: AuthAuditLogRepository,
    private readonly logger: AppLogger,
  ) {}

  async findAll(): Promise<AuthAuditRecordResponseDto[]> {
    const entities = await this.authAuditLogRepository.findAll();
    return entities.map((entity) =>
      AuthAuditRecordResponseDto.fromEntity(entity),
    );
  }

  async findById(id: string): Promise<AuthAuditRecordResponseDto> {
    const entity = await this.authAuditLogRepository.findById(id);
    if (!entity) {
      throw AppException.notFound();
    }
    return AuthAuditRecordResponseDto.fromEntity(entity);
  }

  async deleteById(id: string, actorId: string): Promise<void> {
    const deleted = await this.authAuditLogRepository.deleteById(id);
    if (!deleted) {
      throw AppException.notFound();
    }
    this.logger.securityEvent('admin.auth_audit_deleted', {
      actorId,
      targetAuditId: id,
    });
  }
}
