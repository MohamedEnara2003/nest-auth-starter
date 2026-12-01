
export interface HashedData {
  hash: string;
  pepperVersion: number;
}

export enum HashPurpose {
  PASSWORD = 'password',
  REFRESH_TOKEN = 'refresh_token',
  RESET_TOKEN = 'reset_token',
  SIGNUP_TOKEN = 'signup_token',
  LOGIN_CHALLENGE = 'login_challenge',
  OAUTH_STATE = 'oauth_state',
  OAUTH_HANDOFF = 'oauth_handoff',
  EMAIL_CHANGE = 'email_change',
  TOTP_STATE = 'totp_state',
  STEP_UP_STATE = 'step_up_state',
  RECOVERY_CODE = 'recovery_code',
  OTP = 'otp',
  LOGIN_IDENTIFIER = 'login_identifier',
  AUDIT_IDENTIFIER = 'audit_identifier',
}

export interface RehashableCredential {
  passwordHash: string;
  pepperVersion: number;
}

export interface PepperHash {
hash: Buffer;
version: number;
}

