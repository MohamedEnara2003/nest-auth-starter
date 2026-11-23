import { Inject, Injectable } from '@nestjs/common';
import { AppLogger } from '@common/logger/logger.service.js';
import { MailTemplatesService } from './templates/mail-templates.service.js';
import { MAIL_PROVIDER } from './types/mail.types.js';
import { MailJobName } from './types/mail.types.js';
import { hashMailRecipient } from './utils/mail-recipient-hash.util.js';
import type {
  IMailProvider,
  SendAccountExistsEmailParams,
  SendEmailChangedNoticeParams,
  SendOAuthNoticeParams,
  SendOtpEmailParams,
  SendTwoFactorNoticeParams,
  PasswordResetMailPayload,
} from './types/mail.types.js';

@Injectable()
export class MailService {
  constructor(
    private readonly mailTemplates: MailTemplatesService,
    @Inject(MAIL_PROVIDER) private readonly emailProvider: IMailProvider,
    private readonly logger: AppLogger,
  ) {}

  async sendOtpEmail(params: SendOtpEmailParams): Promise<void> {
    const { email, userName, OTP, type, lang } = params;
    const { htmlContent, subject } = await this.mailTemplates.prepareOtpPayload(
      userName || '',
      OTP,
      type,
      lang,
    );
    await this.emailProvider.sendEmail(
      { email, userName },
      subject,
      htmlContent,
    );
    this.logger.mailEvent('mail.sent', {
      jobName: MailJobName.SEND_OTP,
      recipientHash: hashMailRecipient(email),
    });
  }

  async sendAccountExistsEmail(
    params: SendAccountExistsEmailParams,
  ): Promise<void> {
    const { email, userName, lang } = params;
    const { htmlContent, subject } =
      await this.mailTemplates.prepareAccountExistsPayload(
        userName || '',
        lang,
      );
    await this.emailProvider.sendEmail(
      { email, userName },
      subject,
      htmlContent,
    );
    this.logger.mailEvent('mail.sent', {
      jobName: MailJobName.SEND_ACCOUNT_EXISTS,
      recipientHash: hashMailRecipient(email),
    });
  }

  async sendPasswordResetEmail(
    params: PasswordResetMailPayload,
  ): Promise<void> {
    if (params.type === 'noop') return;

    const { email, userName, resetUrl, lang } = params;
    const { htmlContent, subject } =
      await this.mailTemplates.preparePasswordResetPayload(
        userName ?? '',
        resetUrl,
        lang,
      );
    await this.emailProvider.sendEmail(
      { email, userName },
      subject,
      htmlContent,
    );
    this.logger.mailEvent('mail.sent', {
      jobName: MailJobName.SEND_PASSWORD_RESET,
      recipientHash: hashMailRecipient(email),
    });
  }

  async sendEmailChangedNotice(
    params: SendEmailChangedNoticeParams,
  ): Promise<void> {
    const { email, userName, variant, lang } = params;
    const { htmlContent, subject } =
      await this.mailTemplates.prepareEmailChangedNoticePayload(
        userName ?? '',
        variant,
        lang,
      );
    await this.emailProvider.sendEmail(
      { email, userName },
      subject,
      htmlContent,
    );
    this.logger.mailEvent('mail.sent', {
      jobName: MailJobName.SEND_EMAIL_CHANGED_NOTICE,
      variant,
      recipientHash: hashMailRecipient(email),
    });
  }

  async sendTwoFactorNotice(
    params: SendTwoFactorNoticeParams,
  ): Promise<void> {
    const { email, userName, variant, remainingCodesCount, lang } = params;
    const { htmlContent, subject } =
      await this.mailTemplates.prepareTwoFactorNoticePayload(
        userName ?? '',
        variant,
        remainingCodesCount,
        lang,
      );
    await this.emailProvider.sendEmail(
      { email, userName },
      subject,
      htmlContent,
    );
    this.logger.mailEvent('mail.sent', {
      jobName: MailJobName.SEND_TWO_FACTOR_NOTICE,
      variant,
      recipientHash: hashMailRecipient(email),
    });
  }

  async sendOAuthNotice(params: SendOAuthNoticeParams): Promise<void> {
    const { email, userName, provider, variant, lang } = params;
    const { htmlContent, subject } =
      await this.mailTemplates.prepareOAuthNoticePayload(
        userName ?? '',
        provider,
        variant,
        lang,
      );
    await this.emailProvider.sendEmail(
      { email, userName },
      subject,
      htmlContent,
    );
    this.logger.mailEvent('mail.sent', {
      jobName: MailJobName.SEND_OAUTH_NOTICE,
      provider,
      variant,
      recipientHash: hashMailRecipient(email),
    });
  }
}
