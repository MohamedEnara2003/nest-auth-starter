import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import {
  SECURITY_EVENTS,
  type RecoveryCodeFailedEvent,
  type RecoveryCodeLockedEvent,
  type StepUpLockedEvent,
  type StepUpVerificationFailedEvent,
  type TotpLockedEvent,
  type TotpVerificationFailedEvent,
} from '@common/events/security.events.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '../enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '../enums/auth-audit-severity.enum.js';
import { AUDIT_RECORD_EVENT } from '../events/auth-audit.event.js';
import { AuthAuditService } from '../services/auth-audit.service.js';
import { AuthAuditListener } from './auth-audit.listener.js';

describe('AuthAuditListener', () => {
  const sampleContext = {
    requestId: '11111111-1111-4111-8111-111111111111',
    clientRequestId: null,
    ipAddress: '198.51.100.1',
    userAgent: 'Test/1.0',
    deviceId: 'dev_1234',
  };

  it('maps audit.record and all 4 neutral security.* domain events accurately', async () => {
    const auditService = {
      recordBestEffort: vi.fn(async () => undefined),
    } as unknown as AuthAuditService;
    const logger = {
      securityEvent: vi.fn(),
    } as unknown as AppLogger;

    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        AuthAuditListener,
        { provide: AuthAuditService, useValue: auditService },
        { provide: AppLogger, useValue: logger },
      ],
    }).compile();
    await moduleRef.init();

    const emitter = moduleRef.get(EventEmitter2);
    const listener = moduleRef.get(AuthAuditListener);
    const userId = '22222222-2222-4222-8222-222222222222';

    emitter.emit(AUDIT_RECORD_EVENT, {
      params: {
        eventType: AuthAuditEventType.LOGIN_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        failureReason: 'invalid_password',
      },
      context: sampleContext,
    });

    emitter.emit(SECURITY_EVENTS.TOTP_VERIFICATION_FAILED, {
      userId,
      scope: 'user',
      sameStepReplay: true,
      occurredAt: new Date(),
      context: sampleContext,
    } satisfies TotpVerificationFailedEvent);

    emitter.emit(SECURITY_EVENTS.TOTP_LOCKED, {
      userId,
      lockSeconds: 900,
      occurredAt: new Date(),
      context: sampleContext,
    } satisfies TotpLockedEvent);

    emitter.emit(SECURITY_EVENTS.RECOVERY_CODE_FAILED, {
      userId,
      occurredAt: new Date(),
      context: sampleContext,
    } satisfies RecoveryCodeFailedEvent);

    emitter.emit(SECURITY_EVENTS.RECOVERY_CODE_LOCKED, {
      userId,
      lockSeconds: 900,
      occurredAt: new Date(),
      context: sampleContext,
    } satisfies RecoveryCodeLockedEvent);

    emitter.emit(SECURITY_EVENTS.STEP_UP_VERIFICATION_FAILED, {
      userId,
      flow: 'change_password',
      occurredAt: new Date(),
      context: sampleContext,
    } satisfies StepUpVerificationFailedEvent);

    emitter.emit(SECURITY_EVENTS.STEP_UP_LOCKED, {
      userId,
      flow: 'totp_disable',
      lockSeconds: 900,
      occurredAt: new Date(),
      context: sampleContext,
    } satisfies StepUpLockedEvent);

    await new Promise<void>((resolve) => setImmediate(resolve));
    await listener.flush();

    expect(auditService.recordBestEffort).toHaveBeenCalledTimes(7);
    expect(auditService.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuthAuditEventType.TOTP_VERIFICATION_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        userId,
        failureReason: 'same_step_replay',
        metadata: { scope: 'user', sameStepReplay: true },
        context: sampleContext,
      }),
    );
    expect(auditService.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuthAuditEventType.TOTP_LOCKED,
        outcome: AuthAuditOutcome.DENIED,
        severity: AuthAuditSeverity.WARN,
        userId,
        failureReason: 'totp_locked',
        metadata: { lockSeconds: 900 },
        context: sampleContext,
      }),
    );
    expect(auditService.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuthAuditEventType.STEP_UP_VERIFICATION_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        userId,
        failureReason: 'invalid_password',
        metadata: { flow: 'change_password' },
        context: sampleContext,
      }),
    );
    expect(auditService.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuthAuditEventType.STEP_UP_LOCKED,
        outcome: AuthAuditOutcome.DENIED,
        severity: AuthAuditSeverity.WARN,
        userId,
        failureReason: 'step_up_locked',
        metadata: { flow: 'totp_disable', lockSeconds: 900 },
        context: sampleContext,
      }),
    );
    expect(auditService.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuthAuditEventType.RECOVERY_CODE_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        userId,
        failureReason: 'invalid_recovery_code',
        metadata: {},
        context: sampleContext,
      }),
    );
    expect(auditService.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AuthAuditEventType.RECOVERY_CODE_LOCKED,
        outcome: AuthAuditOutcome.DENIED,
        severity: AuthAuditSeverity.WARN,
        userId,
        failureReason: 'recovery_code_locked',
        metadata: { lockSeconds: 900 },
        context: sampleContext,
      }),
    );

    await moduleRef.close();
  });

  it('catches listener errors without unhandledRejection and drains in-flight promises on shutdown', async () => {
    let resolvePending!: () => void;
    let finished = false;
    const pendingPromise = new Promise<void>((resolve) => {
      resolvePending = () => {
        finished = true;
        resolve();
      };
    });

    const auditService = {
      recordBestEffort: vi
        .fn()
        .mockRejectedValueOnce(new Error('unexpected failure'))
        .mockImplementationOnce(() => pendingPromise),
    } as unknown as AuthAuditService;
    const logger = {
      securityEvent: vi.fn(),
    } as unknown as AppLogger;

    const listener = new AuthAuditListener(auditService, logger);

    // 1. Throwing handler is caught and logged
    await expect(
      listener.handleRecoveryCodeFailed({
        userId: null,
        occurredAt: new Date(),
        context: undefined,
      }),
    ).resolves.toBeUndefined();

    expect(logger.securityEvent).toHaveBeenCalledWith(
      'audit.write_failed',
      expect.objectContaining({
        eventType: AuthAuditEventType.RECOVERY_CODE_FAILED,
        reason: 'Error',
      }),
      'error',
    );

    // 2. Shutdown drains in-flight work
    void listener.handleRecoveryCodeLocked({
      userId: null,
      lockSeconds: 900,
      occurredAt: new Date(),
      context: undefined,
    });

    const shutdownPromise = listener.beforeApplicationShutdown();
    expect(finished).toBe(false);
    resolvePending();
    await shutdownPromise;
    expect(finished).toBe(true);
  });
});
