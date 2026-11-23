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
