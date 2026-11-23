// types/mail.types.ts
import { SupportedLanguage } from '@common/types/i18n.type.js';
import { OTPTypeEnum } from '@modules/otp/enums/otp.enum.js';

export const MAIL_PROVIDER = Symbol('MAIL_PROVIDER');

export enum EmailProvider {
  CONSOLE = 'console',
  MAILPIT = 'mailpit',
  SMTP = 'smtp',
}

export interface MailRecipient {
  email: string;
  userName?: string;
}

export interface IMailProvider {
  sendEmail(
    to: MailRecipient,
    subject: string,
    htmlContent: string,
  ): Promise<void>;
}

export interface SendOtpEmailParams {
  email: string;
  userName?: string;
  OTP: string;
  type: OTPTypeEnum;
  lang?: SupportedLanguage;
}

export interface SendAccountExistsEmailParams {
  email: string;
  userName?: string;
  lang?: SupportedLanguage;
}

export interface SendPasswordResetEmailParams {
  type: 'send';
  email: string;
  userName?: string;
  resetUrl: string;
  lang?: SupportedLanguage;
}

export interface NoopPasswordResetEmailParams {
  type: 'noop';
}

export type EmailChangedNoticeVariant = 'old' | 'new';

export interface SendEmailChangedNoticeParams {
  email: string;
  userName?: string;
  variant: EmailChangedNoticeVariant;
  lang?: SupportedLanguage;
}

export type TwoFactorNoticeVariant =
  | 'enabled'
  | 'disabled'
  | 'recovery_used'
  | 'legacy_reset';

export interface SendTwoFactorNoticeParams {
  email: string;
  userName?: string;
  variant: TwoFactorNoticeVariant;
  remainingCodesCount?: number;
  lang?: SupportedLanguage;
  jobId?: string;
}

export type OAuthNoticeVariant = 'linked' | 'unlinked';

export interface SendOAuthNoticeParams {
  email: string;
  userName?: string;
  provider: string;
  variant: OAuthNoticeVariant;
  lang?: SupportedLanguage;
}

export type PasswordResetMailPayload =
  SendPasswordResetEmailParams | NoopPasswordResetEmailParams;

// BullMQ
export enum MailJobName {
  SEND_OTP = 'send-otp',
  SEND_ACCOUNT_EXISTS = 'send-account-exists',
  SEND_PASSWORD_RESET = 'send-password-reset',
  SEND_EMAIL_CHANGED_NOTICE = 'send-email-changed-notice',
  SEND_TWO_FACTOR_NOTICE = 'send-two-factor-notice',
  SEND_OAUTH_NOTICE = 'send-oauth-notice',
}

export interface MailJobMap extends Record<string, unknown> {
  [MailJobName.SEND_OTP]: SendOtpEmailParams;
  [MailJobName.SEND_ACCOUNT_EXISTS]: SendAccountExistsEmailParams;
  [MailJobName.SEND_PASSWORD_RESET]: PasswordResetMailPayload;
  [MailJobName.SEND_EMAIL_CHANGED_NOTICE]: SendEmailChangedNoticeParams;
  [MailJobName.SEND_TWO_FACTOR_NOTICE]: SendTwoFactorNoticeParams;
  [MailJobName.SEND_OAUTH_NOTICE]: SendOAuthNoticeParams;
}

export const MAIL_JOB_MAX_AGE_MS = 10 * 60 * 1000;
