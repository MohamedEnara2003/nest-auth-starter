import { AppLogger } from '@common/logger/logger.service.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';
import { BaseProcessor, QUEUE_NAMES, QueueProcessor } from '../queue/index.js';
import {
  MAIL_JOB_MAX_AGE_MS,
  MailJobMap,
  MailJobName,
  PasswordResetMailPayload,
} from './types/mail.types.js';
import { MailService } from './mail.service.js';
import { hashMailRecipient } from './utils/mail-recipient-hash.util.js';

@Injectable()
@QueueProcessor(QUEUE_NAMES.MAIL)
export class MailProcessor extends BaseProcessor<MailJobMap[MailJobName]> {
  constructor(
    config: ConfigService,
    logger: AppLogger,
    private readonly mailService: MailService,
  ) {
    super(config, logger, (job) => {
      if (job.name === MailJobName.SEND_OTP) {
        return config.getOrThrow<number>('OTP_EXPIRATION_TIME') * 1000;
      }
      if (job.name === MailJobName.SEND_PASSWORD_RESET) {
        return config.getOrThrow<number>('PASSWORD_RESET_TTL_SECONDS') * 1000;
      }
      return MAIL_JOB_MAX_AGE_MS;
    });
  }

  protected async handle(
    job: Job<MailJobMap[MailJobName], void, string>,
  ): Promise<void> {
    switch (job.name) {
      case MailJobName.SEND_OTP:
        await this.mailService.sendOtpEmail(
          job.data as MailJobMap[MailJobName.SEND_OTP],
        );
        return;
      case MailJobName.SEND_ACCOUNT_EXISTS:
        await this.mailService.sendAccountExistsEmail(
          job.data as MailJobMap[MailJobName.SEND_ACCOUNT_EXISTS],
        );
        return;
      case MailJobName.SEND_PASSWORD_RESET:
        await this.mailService.sendPasswordResetEmail(
          job.data as MailJobMap[MailJobName.SEND_PASSWORD_RESET],
        );
        return;
      case MailJobName.SEND_EMAIL_CHANGED_NOTICE:
        await this.mailService.sendEmailChangedNotice(
          job.data as MailJobMap[MailJobName.SEND_EMAIL_CHANGED_NOTICE],
        );
        return;
      case MailJobName.SEND_TWO_FACTOR_NOTICE:
        await this.mailService.sendTwoFactorNotice(
          job.data as MailJobMap[MailJobName.SEND_TWO_FACTOR_NOTICE],
        );
        return;
      case MailJobName.SEND_OAUTH_NOTICE:
        await this.mailService.sendOAuthNotice(
          job.data as MailJobMap[MailJobName.SEND_OAUTH_NOTICE],
        );
        return;
      default:
        throw new UnrecoverableError(`Unknown mail job: ${job.name}`);
    }
  }

  protected onPermanentFailure(
    job: Job<MailJobMap[MailJobName]>,
    error: Error,
  ): void {
    const data = job.data as PasswordResetMailPayload | { email?: string };
    this.logger.mailEvent('mail.permanent_failure', {
      jobId: job.id,
      jobName: job.name,
      recipientHash:
        'email' in data && typeof data.email === 'string'
          ? hashMailRecipient(data.email)
          : 'unknown',
      reason: error.name,
    });
  }

  protected failureDetail(
    job: Job<MailJobMap[MailJobName]>,
    error: Error,
  ): string {
    return job.name === MailJobName.SEND_PASSWORD_RESET ||
      job.name === MailJobName.SEND_EMAIL_CHANGED_NOTICE ||
      job.name === MailJobName.SEND_TWO_FACTOR_NOTICE ||
      job.name === MailJobName.SEND_OAUTH_NOTICE
      ? error.name
      : error.message;
  }
}
