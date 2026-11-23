import { AppLogger } from '@common/logger/logger.service.js';
import { ConfigService } from '@nestjs/config';
import { InternalServerErrorException } from '@nestjs/common';
import { IMailProvider, MailRecipient } from '../types/mail.types.js';
import { hashMailRecipient } from '../utils/mail-recipient-hash.util.js';

export class ConsoleMailProvider implements IMailProvider {
  constructor(
    private readonly logger: AppLogger,
    config: ConfigService,
  ) {
    if (config.get<string>('NODE_ENV') === 'production') {
      throw new Error('ConsoleMailProvider cannot be used in production');
    }
  }

  async sendEmail(
    to: MailRecipient,
    subject: string,
    _htmlContent: string,
  ): Promise<void> {
    const sanitizedSubject = subject.replace(/[\r\n]+/g, ' ').trim();
    if (!sanitizedSubject) {
      throw new InternalServerErrorException('Email subject cannot be empty');
    }

    this.logger.log('[Development email captured]', {
      recipientHash: hashMailRecipient(to.email),
      subject: sanitizedSubject,
    });
  }
}
