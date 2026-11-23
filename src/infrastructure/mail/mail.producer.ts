import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { AppLogger } from '@common/logger/logger.service.js';
import type { Queue } from 'bullmq';
import { I18nContext } from 'nestjs-i18n';
import {
  DEFAULT_LANGUAGE,
  SupportedLanguage,
} from '@common/types/i18n.type.js';
import { BaseProducer, QUEUE_NAMES } from '../queue/index.js';
import { MailJobMap, MailJobName } from './types/mail.types.js';
import { hashMailRecipient } from './utils/mail-recipient-hash.util.js';
import type {
  SendAccountExistsEmailParams,
  SendEmailChangedNoticeParams,
  SendOAuthNoticeParams,
  SendOtpEmailParams,
  SendTwoFactorNoticeParams,
  PasswordResetMailPayload,
} from './types/mail.types.js';

@Injectable()
export class MailProducer extends BaseProducer<MailJobMap> {
  constructor(
    @InjectQueue(QUEUE_NAMES.MAIL) queue: Queue,
    private readonly logger: AppLogger,
  ) {
    super(queue);
  }

  async enqueueOtpEmail(params: SendOtpEmailParams): Promise<void> {
    const lang = (params.lang ??
      I18nContext.current()?.lang ??
      DEFAULT_LANGUAGE) as SupportedLanguage;
    await this.add(MailJobName.SEND_OTP, { ...params, lang });
    this.logger.mailEvent('mail.enqueued', {
      jobName: MailJobName.SEND_OTP,
      recipientHash: hashMailRecipient(params.email),
    });
  }

  async enqueueAccountExistsEmail(
    params: SendAccountExistsEmailParams,
  ): Promise<void> {
    const lang = (params.lang ??
      I18nContext.current()?.lang ??
      DEFAULT_LANGUAGE) as SupportedLanguage;
    await this.add(MailJobName.SEND_ACCOUNT_EXISTS, { ...params, lang });
    this.logger.mailEvent('mail.enqueued', {
      jobName: MailJobName.SEND_ACCOUNT_EXISTS,
      recipientHash: hashMailRecipient(params.email),
    });
  }

  async enqueuePasswordResetEmail(
    params: PasswordResetMailPayload,
  ): Promise<void> {
    const payload: PasswordResetMailPayload =
      params.type === 'send'
        ? {
            ...params,
            lang: (params.lang ??
              I18nContext.current()?.lang ??
              DEFAULT_LANGUAGE) as SupportedLanguage,
          }
        : { type: 'noop' };

    await this.add(MailJobName.SEND_PASSWORD_RESET, payload, {
      removeOnComplete: true,
      removeOnFail: true,
    });

    this.logger.mailEvent('mail.enqueued', {
      jobName: MailJobName.SEND_PASSWORD_RESET,
      ...(params.type === 'send'
        ? { recipientHash: hashMailRecipient(params.email) }
        : {}),
    });
  }

  async enqueueEmailChangedNotice(
    params: SendEmailChangedNoticeParams,
  ): Promise<void> {
    const lang = (params.lang ??
      I18nContext.current()?.lang ??
      DEFAULT_LANGUAGE) as SupportedLanguage;
    await this.add(
      MailJobName.SEND_EMAIL_CHANGED_NOTICE,
      { ...params, lang },
      { removeOnComplete: true, removeOnFail: true },
    );
    this.logger.mailEvent('mail.enqueued', {
      jobName: MailJobName.SEND_EMAIL_CHANGED_NOTICE,
      variant: params.variant,
      recipientHash: hashMailRecipient(params.email),
    });
  }

  async enqueueTwoFactorNotice(
    params: SendTwoFactorNoticeParams,
  ): Promise<void> {
    const { jobId, ...payload } = params;
    const lang = (payload.lang ??
      I18nContext.current()?.lang ??
      DEFAULT_LANGUAGE) as SupportedLanguage;
    await this.add(
      MailJobName.SEND_TWO_FACTOR_NOTICE,
      { ...payload, lang },
      {
        removeOnComplete: true,
        removeOnFail: true,
        ...(jobId ? { jobId } : {}),
      },
    );
    this.logger.mailEvent('mail.enqueued', {
      jobName: MailJobName.SEND_TWO_FACTOR_NOTICE,
      variant: params.variant,
      recipientHash: hashMailRecipient(params.email),
    });
  }

  async enqueueOAuthNotice(params: SendOAuthNoticeParams): Promise<void> {
    const lang = (params.lang ??
      I18nContext.current()?.lang ??
      DEFAULT_LANGUAGE) as SupportedLanguage;
    await this.add(
      MailJobName.SEND_OAUTH_NOTICE,
      { ...params, lang },
      { removeOnComplete: true, removeOnFail: true },
    );
    this.logger.mailEvent('mail.enqueued', {
      jobName: MailJobName.SEND_OAUTH_NOTICE,
      provider: params.provider,
      variant: params.variant,
      recipientHash: hashMailRecipient(params.email),
    });
  }
}
