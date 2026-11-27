import { Injectable } from '@nestjs/common';
import { AppException } from '@common/exceptions/app.exception.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { Paginated } from '@common/pagination/pagination.types.js';
import { AuthAuditLogRepository } from '@modules/iam/auth-audit/repositories/auth-audit-log.repository.js';
import { AuthAuditRecordResponseDto } from './dtos/auth-audit-record-response.dto.js';
import type { ListAuthAuditQueryDto } from './dtos/list-auth-audit-query.dto.js';

@Injectable()
export class AdminAuthAuditService {
  constructor(
    private readonly authAuditLogRepository: AuthAuditLogRepository,
    private readonly logger: AppLogger,
  ) {}

  async findAll(
    query: ListAuthAuditQueryDto,
  ): Promise<Paginated<AuthAuditRecordResponseDto>> {
    const page = await this.authAuditLogRepository.findPaginated(query);
    return page.map((entity) => AuthAuditRecordResponseDto.fromEntity(entity));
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
