import {
  BeforeApplicationShutdown,
  Injectable,
  OnApplicationShutdown,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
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
import {
  AUDIT_RECORD_EVENT,
  type AuditRecordEventPayload,
} from '../events/auth-audit.event.js';
import { AuthAuditService } from '../services/auth-audit.service.js';

@Injectable()
export class AuthAuditListener
  implements BeforeApplicationShutdown, OnApplicationShutdown
{
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly auditService: AuthAuditService,
    private readonly logger: AppLogger,
  ) {}

  @OnEvent(AUDIT_RECORD_EVENT, { async: true })
  handleAuditRecord(payload: AuditRecordEventPayload): Promise<void> {
    return this.track(payload.params.eventType, () =>
      this.auditService.recordBestEffort({
        ...payload.params,
        context: payload.context,
      }),
    );
  }

  @OnEvent(SECURITY_EVENTS.TOTP_VERIFICATION_FAILED, { async: true })
  handleTotpVerificationFailed(
    payload: TotpVerificationFailedEvent,
  ): Promise<void> {
    return this.track(AuthAuditEventType.TOTP_VERIFICATION_FAILED, () =>
      this.auditService.recordBestEffort({
        eventType: AuthAuditEventType.TOTP_VERIFICATION_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        userId: payload.userId,
        failureReason: payload.sameStepReplay
          ? 'same_step_replay'
          : 'invalid_totp',
        metadata: {
          scope: payload.scope,
          sameStepReplay: payload.sameStepReplay,
        },
        context: payload.context,
      }),
    );
  }

  @OnEvent(SECURITY_EVENTS.TOTP_LOCKED, { async: true })
  handleTotpLocked(payload: TotpLockedEvent): Promise<void> {
    return this.track(AuthAuditEventType.TOTP_LOCKED, () =>
      this.auditService.recordBestEffort({
        eventType: AuthAuditEventType.TOTP_LOCKED,
        outcome: AuthAuditOutcome.DENIED,
        severity: AuthAuditSeverity.WARN,
        userId: payload.userId,
        failureReason: 'totp_locked',
        metadata: { lockSeconds: payload.lockSeconds },
        context: payload.context,
      }),
    );
  }

  @OnEvent(SECURITY_EVENTS.RECOVERY_CODE_FAILED, { async: true })
  handleRecoveryCodeFailed(payload: RecoveryCodeFailedEvent): Promise<void> {
    return this.track(AuthAuditEventType.RECOVERY_CODE_FAILED, () =>
      this.auditService.recordBestEffort({
        eventType: AuthAuditEventType.RECOVERY_CODE_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        userId: payload.userId,
        failureReason: 'invalid_recovery_code',
        metadata: {},
        context: payload.context,
      }),
    );
  }

  @OnEvent(SECURITY_EVENTS.RECOVERY_CODE_LOCKED, { async: true })
  handleRecoveryCodeLocked(payload: RecoveryCodeLockedEvent): Promise<void> {
    return this.track(AuthAuditEventType.RECOVERY_CODE_LOCKED, () =>
      this.auditService.recordBestEffort({
        eventType: AuthAuditEventType.RECOVERY_CODE_LOCKED,
        outcome: AuthAuditOutcome.DENIED,
        severity: AuthAuditSeverity.WARN,
        userId: payload.userId,
        failureReason: 'recovery_code_locked',
        metadata: { lockSeconds: payload.lockSeconds },
        context: payload.context,
      }),
    );
  }

  @OnEvent(SECURITY_EVENTS.STEP_UP_VERIFICATION_FAILED, { async: true })
  handleStepUpVerificationFailed(
    payload: StepUpVerificationFailedEvent,
  ): Promise<void> {
    return this.track(AuthAuditEventType.STEP_UP_VERIFICATION_FAILED, () =>
      this.auditService.recordBestEffort({
        eventType: AuthAuditEventType.STEP_UP_VERIFICATION_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        userId: payload.userId,
        failureReason: 'invalid_password',
        metadata: { flow: payload.flow },
        context: payload.context,
      }),
    );
  }

  @OnEvent(SECURITY_EVENTS.STEP_UP_LOCKED, { async: true })
  handleStepUpLocked(payload: StepUpLockedEvent): Promise<void> {
    return this.track(AuthAuditEventType.STEP_UP_LOCKED, () =>
      this.auditService.recordBestEffort({
        eventType: AuthAuditEventType.STEP_UP_LOCKED,
        outcome: AuthAuditOutcome.DENIED,
        severity: AuthAuditSeverity.WARN,
        userId: payload.userId,
        failureReason: 'step_up_locked',
        metadata: {
          flow: payload.flow,
          lockSeconds: payload.lockSeconds,
        },
        context: payload.context,
      }),
    );
  }



  async flush(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled(this.inFlight);
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.flush();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.flush();
  }

  private track(
    eventType: string,
    work: () => Promise<void>,
  ): Promise<void> {
    const task = (async () => {
      try {
        await work();
      } catch (error) {
        this.logger.securityEvent(
          'audit.write_failed',
          {
            eventType,
            reason: error instanceof Error ? error.name : 'UnknownError',
          },
          'error',
        );
      }
    })();

    this.inFlight.add(task);
    void task.finally(() => {
      this.inFlight.delete(task);
    });
    return task;
  }
}
