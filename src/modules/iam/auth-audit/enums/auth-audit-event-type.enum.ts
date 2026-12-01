export enum AuthAuditEventType {
  // Signup (2)
  SIGNUP_VERIFIED = 'signup_verified',
  SIGNUP_COMPLETED = 'signup_completed',

  // Login (6)
  LOGIN_SUCCESS = 'login_success',
  LOGIN_FAILED = 'login_failed',
  LOGIN_LOCKED = 'login_locked',
  LOGIN_CHALLENGE_ISSUED = 'login_challenge_issued',
  LOGIN_2FA_VERIFIED = 'login_2fa_verified',
  LOGIN_RECOVERY_VERIFIED = 'login_recovery_verified',

  // OAuth (7)
  OAUTH_SIGNUP_PROVISIONED = 'oauth_signup_provisioned',
  OAUTH_LOGIN_SUCCESS = 'oauth_login_success',
  OAUTH_LOGIN_FAILED = 'oauth_login_failed',
  OAUTH_LINKED = 'oauth_linked',
  OAUTH_LINK_FAILED = 'oauth_link_failed',
  OAUTH_UNLINKED = 'oauth_unlinked',
  OAUTH_UNLINK_BLOCKED = 'oauth_unlink_blocked',

  // Sessions (4)
  REFRESH_TOKEN_REUSED = 'refresh_token_reused',
  LOGOUT = 'logout',
  SESSION_REVOKED = 'session_revoked',
  SESSIONS_REVOKED_ALL = 'sessions_revoked_all',

  // Password & Step-Up (5)
  PASSWORD_RESET_REQUESTED = 'password_reset_requested',
  PASSWORD_RESET_CONFIRMED = 'password_reset_confirmed',
  PASSWORD_CHANGED = 'password_changed',
  STEP_UP_VERIFICATION_FAILED = 'step_up_verification_failed',
  STEP_UP_LOCKED = 'step_up_locked',

  // TOTP 2FA (9)
  TOTP_ENROLLMENT_STARTED = 'totp_enrollment_started',
  TOTP_ENABLED = 'totp_enabled',
  TOTP_DISABLED = 'totp_disabled',
  TOTP_VERIFICATION_FAILED = 'totp_verification_failed',
  TOTP_LOCKED = 'totp_locked',
  TOTP_CREDENTIAL_MISSING = 'totp_credential_missing',
  RECOVERY_CODE_FAILED = 'recovery_code_failed',
  RECOVERY_CODE_LOCKED = 'recovery_code_locked',
  RECOVERY_CODES_REGENERATED = 'recovery_codes_regenerated',

  // Account (4)
  EMAIL_CHANGE_REQUESTED = 'email_change_requested',
  EMAIL_CHANGED = 'email_changed',
  ACCOUNT_DELETED = 'account_deleted',
  ACCOUNT_STATUS_CHANGED = 'account_status_changed',
}
