import type { RequestContext } from '@common/context/request-context.interface.js';

export const SECURITY_EVENTS = {
  TOTP_VERIFICATION_FAILED: 'security.totp_verification_failed',
  TOTP_LOCKED: 'security.totp_locked',
  RECOVERY_CODE_FAILED: 'security.recovery_code_failed',
  RECOVERY_CODE_LOCKED: 'security.recovery_code_locked',
} as const;

export type SecurityEventName =
  (typeof SECURITY_EVENTS)[keyof typeof SECURITY_EVENTS];

export interface SecurityEventBase {
  userId: string | null;
  occurredAt: Date;
  context: RequestContext | undefined;
}

export interface TotpVerificationFailedEvent extends SecurityEventBase {
  scope: 'user' | 'setup';
  sameStepReplay: boolean;
}

export interface TotpLockedEvent extends SecurityEventBase {
  lockSeconds: number;
}

export interface RecoveryCodeFailedEvent extends SecurityEventBase {}

export interface RecoveryCodeLockedEvent extends SecurityEventBase {
  lockSeconds: number;
}
