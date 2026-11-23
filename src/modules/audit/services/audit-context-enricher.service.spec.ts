import type { RequestContextService } from '@common/context/request-context.service.js';
import type { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '../enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '../enums/auth-audit-severity.enum.js';
import { AuditContextEnricher } from './audit-context-enricher.service.js';

describe('AuditContextEnricher', () => {
  const createEnricher = (clsContext?: ReturnType<RequestContextService['get']>) => {
    const requestContext = {
      get: vi.fn(() => clsContext),
    } as unknown as RequestContextService;

    const fakeHash = Buffer.alloc(32, 0xab);
    const pepperService = {
      hash: vi.fn(() => ({ hash: fakeHash, version: 2 })),
    } as unknown as PepperService;

    return {
      enricher: new AuditContextEnricher(requestContext, pepperService),
      requestContext,
      pepperService,
      fakeHash,
    };
  };

  it('enriches from CLS context, normalizes self-service actorId to null, and hashes normalized identifier', () => {
    const userId = '11111111-1111-4111-8111-111111111111';
    const requestId = '22222222-2222-4222-8222-222222222222';
    const { enricher, pepperService, fakeHash } = createEnricher({
      requestId,
      clientRequestId: null,
      ipAddress: '203.0.113.5',
      userAgent: 'Mozilla/5.0',
      deviceId: 'device_1234',
    });

    const enriched = enricher.enrich(
      {
        eventType: AuthAuditEventType.LOGIN_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        userId,
        actorId: userId, // self-service -> must become null
        identifier: '  Alice@Example.COM ',
        failureReason: 'invalid_password',
      },
      {},
    );

    expect(pepperService.hash).toHaveBeenCalledWith(
      HashPurpose.AUDIT_IDENTIFIER,
      'alice@example.com',
    );
    expect(enriched).toEqual({
      eventType: AuthAuditEventType.LOGIN_FAILED,
      outcome: AuthAuditOutcome.FAILURE,
      severity: AuthAuditSeverity.WARN,
      userId,
      actorId: null,
      sessionId: null,
      requestId,
      ipAddress: '203.0.113.5',
      userAgent: 'Mozilla/5.0',
      deviceId: 'device_1234',
      identifierHash: fakeHash,
      pepperVersion: 2,
      failureReason: 'invalid_password',
      metadata: {},
    });
  });

  it('preserves distinct actorId, prefers explicit context snapshot, and coerces invalid IPs and UUIDs to null', () => {
    const userId = '11111111-1111-4111-8111-111111111111';
    const adminId = '33333333-3333-4333-8333-333333333333';
    const snapshotReqId = '44444444-4444-4444-8444-444444444444';
    const { enricher } = createEnricher(undefined);

    const enriched = enricher.enrich(
      {
        eventType: AuthAuditEventType.ACCOUNT_STATUS_CHANGED,
        outcome: AuthAuditOutcome.SUCCESS,
        userId,
        actorId: adminId,
        context: {
          requestId: snapshotReqId,
          clientRequestId: null,
          ipAddress: 'unknown',
          userAgent: 'x'.repeat(600),
          deviceId: 'd'.repeat(200),
        },
        failureReason: 'r'.repeat(100),
      },
      { nextStatus: 'suspended' },
    );

    expect(enriched.actorId).toBe(adminId);
    expect(enriched.requestId).toBe(snapshotReqId);
    expect(enriched.ipAddress).toBeNull();
    expect(enriched.userAgent).toHaveLength(512);
    expect(enriched.deviceId).toHaveLength(128);
    expect(enriched.failureReason).toHaveLength(64);
    expect(enriched.identifierHash).toBeNull();
    expect(enriched.pepperVersion).toBeNull();
  });
});
