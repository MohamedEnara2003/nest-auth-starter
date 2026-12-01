import type { StepUpFlow } from '@common/events/security.events.js';
import type { SupportedLanguage } from '@common/types/i18n.type.js';
import { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';

export type AuditOAuthProvider = 'google';
export type AuditUserStatus = 'active' | 'suspended' | 'deleted';
export type AuditStepUpMethod = 'none' | 'totp' | 'recovery_code';
export type AuditSecondFactorStepUpMethod = 'totp' | 'recovery_code';
export type AuditSessionRevokeReason =
  | 'logout'
  | 'logout_all'
  | 'password_change'
  | 'password_reset'
  | 'account_suspended'
  | 'account_deleted'
  | 'admin_revoked'
  | 'reuse_detected'
  | 'suspicious_activity'
  | 'max_sessions_exceeded'
  | 'email_changed'
  | 'two_factor_disabled'
  | 'oauth_unlinked'
  | 'role_changed';

export interface AuditEventMap {
  [AuthAuditEventType.SIGNUP_VERIFIED]: Record<string, never>;
  [AuthAuditEventType.SIGNUP_COMPLETED]: { locale: SupportedLanguage  , displayName?: string };

  [AuthAuditEventType.LOGIN_SUCCESS]: {
    method: 'password';
    evictedSessionCount: number;
  };
  [AuthAuditEventType.LOGIN_FAILED]: { compensatedSessionId?: string };
  [AuthAuditEventType.LOGIN_LOCKED]: {
    lockRemainingMs: number;
    attemptCount: number;
  };
  [AuthAuditEventType.LOGIN_CHALLENGE_ISSUED]: {
    primaryMethod: 'password' | 'oauth';
    provider?: AuditOAuthProvider;
  };
  [AuthAuditEventType.LOGIN_2FA_VERIFIED]: {
    method: 'totp';
    evictedSessionCount: number;
  };
  [AuthAuditEventType.LOGIN_RECOVERY_VERIFIED]: {
    method: 'recovery_code';
    remainingCodesCount: number;
    evictedSessionCount: number;
  };

  [AuthAuditEventType.OAUTH_SIGNUP_PROVISIONED]: {
    provider: AuditOAuthProvider;
  };
  [AuthAuditEventType.OAUTH_LOGIN_SUCCESS]: {
    provider: AuditOAuthProvider;
    evictedSessionCount: number;
  };
  [AuthAuditEventType.OAUTH_LOGIN_FAILED]: {
    provider: AuditOAuthProvider;
    mode: 'login' | 'link';
    compensatedSessionId?: string;
  };
  [AuthAuditEventType.OAUTH_LINKED]: { provider: AuditOAuthProvider };
  [AuthAuditEventType.OAUTH_LINK_FAILED]: { provider: AuditOAuthProvider };
  [AuthAuditEventType.OAUTH_UNLINKED]: {
    provider: AuditOAuthProvider;
    revokedSessionCount: number;
  };
  [AuthAuditEventType.OAUTH_UNLINK_BLOCKED]: { provider: AuditOAuthProvider };

  [AuthAuditEventType.REFRESH_TOKEN_REUSED]: Record<string, never>;
  [AuthAuditEventType.LOGOUT]: Record<string, never>;
  [AuthAuditEventType.SESSION_REVOKED]: {
    revokeReason: AuditSessionRevokeReason;
  };
  [AuthAuditEventType.SESSIONS_REVOKED_ALL]: {
    exceptCurrent: boolean;
    revokedSessionCount: number;
  };

  [AuthAuditEventType.PASSWORD_RESET_REQUESTED]: { userFound: boolean };
  [AuthAuditEventType.PASSWORD_RESET_CONFIRMED]: {
    initialCredentialCreated: boolean;
    revokedSessionCount: number;
  };
  [AuthAuditEventType.PASSWORD_CHANGED]: {
    stepUpMethod: AuditStepUpMethod;
    revokedSessionCount: number;
  };
  [AuthAuditEventType.STEP_UP_VERIFICATION_FAILED]: {
    flow: StepUpFlow;
  };
  [AuthAuditEventType.STEP_UP_LOCKED]: {
    flow: StepUpFlow;
    lockSeconds: number;
  };

  [AuthAuditEventType.TOTP_ENROLLMENT_STARTED]: Record<string, never>;
  [AuthAuditEventType.TOTP_ENABLED]: Record<string, never>;
  [AuthAuditEventType.TOTP_DISABLED]: {
    stepUpMethod: AuditSecondFactorStepUpMethod;
    revokedSessionCount: number;
  };
  [AuthAuditEventType.TOTP_VERIFICATION_FAILED]: {
    scope: 'user' | 'setup';
    sameStepReplay: boolean;
  };
  [AuthAuditEventType.TOTP_LOCKED]: { lockSeconds: number };
  [AuthAuditEventType.TOTP_CREDENTIAL_MISSING]: {
    flow: 'password' | 'oauth' | 'challenge';
  };
  [AuthAuditEventType.RECOVERY_CODE_FAILED]: Record<string, never>;
  [AuthAuditEventType.RECOVERY_CODE_LOCKED]: { lockSeconds: number };
  [AuthAuditEventType.RECOVERY_CODES_REGENERATED]: Record<string, never>;

  [AuthAuditEventType.EMAIL_CHANGE_REQUESTED]: {
    stepUpMethod: AuditStepUpMethod;
  };
  [AuthAuditEventType.EMAIL_CHANGED]: { revokedSessionCount: number };
  [AuthAuditEventType.ACCOUNT_DELETED]: {
    initiator: 'self' | 'system';
    revokedSessionCount: number;
  };
  [AuthAuditEventType.ACCOUNT_STATUS_CHANGED]: {
    nextStatus: AuditUserStatus;
    revokedSessionCount?: number;
  };
}
