import { AppLogger } from '@common/logger/logger.service.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { Transporter } from 'nodemailer';
import type { IMailProvider, MailRecipient } from '../types/mail.types.js';
import { hashMailRecipient } from '../utils/mail-recipient-hash.util.js';

export class SmtpMailProvider implements IMailProvider, OnModuleDestroy {
  private readonly transporter: Transporter;
  private readonly fromEmail: string;
  private readonly fromName: string;

  constructor(
    configService: ConfigService,
    private readonly logger: AppLogger,
  ) {
    const secure = configService.getOrThrow<boolean>('SMTP_SECURE');
    this.transporter = nodemailer.createTransport({
      host: configService.getOrThrow<string>('SMTP_HOST'),
      port: configService.getOrThrow<number>('SMTP_PORT'),
      secure,
      requireTLS: !secure,
      auth: {
        user: configService.getOrThrow<string>('SMTP_USER'),
        pass: configService.getOrThrow<string>('SMTP_PASSWORD'),
      },
      pool: true,
      maxConnections: 3,
      connectionTimeout: configService.getOrThrow<number>('MAIL_TIMEOUT_MS'),
      greetingTimeout: configService.getOrThrow<number>('MAIL_TIMEOUT_MS'),
      socketTimeout: configService.getOrThrow<number>('MAIL_TIMEOUT_MS'),
    });
    this.fromEmail = configService.getOrThrow<string>('MAIL_FROM_ADDRESS');
    this.fromName = configService.get<string>('MAIL_FROM_NAME', 'No Reply');
  }

  async sendEmail(
    to: MailRecipient,
    subject: string,
    htmlContent: string,
  ): Promise<void> {
    const sanitizedSubject = subject.replace(/[\r\n]+/g, ' ').trim();
    if (!sanitizedSubject) {
      throw AppException.internalError();
    }

    try {
      await this.transporter.sendMail({
        from: { name: this.fromName, address: this.fromEmail },
        to: to.userName
          ? { name: to.userName.replace(/[\r\n"<>]/g, ''), address: to.email }
          : to.email,
        subject: sanitizedSubject,
        html: htmlContent,
      });
      this.logger.log('SMTP email sent', {
        recipientHash: hashMailRecipient(to.email),
      });
    } catch (error) {
      this.logger.error(
        'SMTP email delivery failed',
        error instanceof Error
          ? (error.stack ?? error.message)
          : 'Unknown error',
      );
      throw AppException.mailSendFailed();
    }
  }

  onModuleDestroy(): void {
    this.transporter.close();
  }
}
