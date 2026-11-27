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

