import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { Paginated } from '@common/pagination/pagination.types.js';
import type { AuthAuditLogEntity } from '@modules/iam/auth-audit/entities/auth-audit-log.entity.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';
import { AdminAuthAuditService } from './auth-audit.service.js';
import { AuthAuditRecordResponseDto } from './dtos/auth-audit-record-response.dto.js';

function makeAuditEntity(
  overrides: Partial<AuthAuditLogEntity> = {},
): AuthAuditLogEntity {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    createdAt: new Date('2026-11-23T12:00:00.000Z'),
    eventType: AuthAuditEventType.LOGIN_SUCCESS,
    outcome: AuthAuditOutcome.SUCCESS,
    severity: AuthAuditSeverity.INFO,
    userId: '22222222-2222-4222-8222-222222222222',
    actorId: null,
    sessionId: '33333333-3333-4333-8333-333333333333',
    requestId: '44444444-4444-4444-8444-444444444444',
    ipAddress: '203.0.113.10',
    userAgent: 'Mozilla/5.0',
    deviceId: 'device-1',
    identifierHash: Buffer.alloc(32, 0xab),
    pepperVersion: 2,
    failureReason: null,
    metadata: { method: 'password' },
    ...overrides,
  };
}

describe('AdminAuthAuditService', () => {
  let repo: {
    findPaginated: ReturnType<typeof vi.fn>;
    findById: ReturnType<typeof vi.fn>;
    deleteById: ReturnType<typeof vi.fn>;
  };
  let logger: {
    securityEvent: ReturnType<typeof vi.fn>;
  };
  let service: AdminAuthAuditService;

  beforeEach(() => {
    repo = {
      findPaginated: vi.fn(),
      findById: vi.fn(),
      deleteById: vi.fn(),
    };
    logger = {
      securityEvent: vi.fn(),
    };
    service = new AdminAuthAuditService(repo as never, logger as never);
  });

  it('returns mapped Paginated DTOs from findAll and strips identifierHash and pepperVersion', async () => {
    const entity = makeAuditEntity();
    repo.findPaginated.mockResolvedValue(
      Paginated.cursor([entity], {
        limit: 20,
        nextCursor: null,
        previousCursor: null,
        hasNextPage: false,
        hasPreviousPage: false,
      }),
    );

    const result = await service.findAll({ limit: 20 });

    expect(result).toBeInstanceOf(Paginated);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toBeInstanceOf(AuthAuditRecordResponseDto);
    expect(result.items[0]).toEqual({
      id: entity.id,
      createdAt: entity.createdAt,
      eventType: entity.eventType,
      outcome: entity.outcome,
      severity: entity.severity,
      userId: entity.userId,
      actorId: entity.actorId,
      sessionId: entity.sessionId,
      requestId: entity.requestId,
      ipAddress: entity.ipAddress,
      userAgent: entity.userAgent,
      deviceId: entity.deviceId,
      failureReason: entity.failureReason,
      metadata: entity.metadata,
    });
    expect('identifierHash' in result.items[0]).toBe(false);
    expect('pepperVersion' in result.items[0]).toBe(false);
  });

  it('returns a mapped DTO from findById when found', async () => {
    const entity = makeAuditEntity();
    repo.findById.mockResolvedValue(entity);

    const result = await service.findById(entity.id);

    expect(repo.findById).toHaveBeenCalledWith(entity.id);
    expect(result).toBeInstanceOf(AuthAuditRecordResponseDto);
    expect(result.id).toBe(entity.id);
    expect('identifierHash' in result).toBe(false);
    expect('pepperVersion' in result).toBe(false);
  });

  it('throws AppException.notFound from findById when record does not exist', async () => {
    repo.findById.mockResolvedValue(null);

    await expect(
      service.findById('99999999-9999-4999-8999-999999999999'),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).getStatus()).toBe(404);
      expect((error as AppException).code).toBe(ErrorCode.RESOURCE_NOT_FOUND);
      return true;
    });
  });

  it('deletes record and emits admin.auth_audit_deleted security event on success', async () => {
    repo.deleteById.mockResolvedValue(true);

    await service.deleteById(
      '11111111-1111-4111-8111-111111111111',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    );

    expect(repo.deleteById).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
    );
    expect(logger.securityEvent).toHaveBeenCalledWith(
      'admin.auth_audit_deleted',
      {
        actorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        targetAuditId: '11111111-1111-4111-8111-111111111111',
      },
    );
  });

  it('throws AppException.notFound from deleteById without logging when record does not exist', async () => {
    repo.deleteById.mockResolvedValue(false);

    await expect(
      service.deleteById(
        '99999999-9999-4999-8999-999999999999',
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      ),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).getStatus()).toBe(404);
      expect((error as AppException).code).toBe(ErrorCode.RESOURCE_NOT_FOUND);
      return true;
    });
    expect(logger.securityEvent).not.toHaveBeenCalled();
  });
});
