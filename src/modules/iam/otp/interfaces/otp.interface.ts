export interface OtpRequestResult {
  status: 'sent';
  cooldownMs: number;
}

export interface OtpKeys {
  code: string;
  retry: string;
  resend: string;
  cooldown: string;
  lock: string;
}

export type MailDispatchPurpose = 'account-exists' | 'password-reset';

export interface MailDispatchSlot {
  cooldownKey: string;
  resendKey: string;
  token: string;
}
