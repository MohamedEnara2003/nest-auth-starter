

export const enum RequestScriptStatus {
  COOLDOWN = 0,
  SENT = 1,
  RESEND_LIMIT_REACHED = 2,
  LOCKED = 3,
}

export const enum VerifyScriptStatus {
  EXPIRED = 0,
  VALID = 1,
  LOCKED = 2,
  INVALID = 3,
}


export enum OTPTypeEnum {
  // Account Verification
  CONFIRM_EMAIL = 'ConfirmEmail',
  // Authentication & Access
  VERIFY_NEW_DEVICE = 'VerifyNewDevice', // Replaces SECURITY_NOTIFICATION
  // Security & Account Recovery
  RESET_PASSWORD = 'ResetPassword',
  // Sensitive Profile Changes
  UPDATE_EMAIL = 'UpdateEmail',
  DELETE_ACCOUNT = 'DeleteAccount', // Added: High-security destructive action
}


