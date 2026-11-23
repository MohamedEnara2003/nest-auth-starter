import { AppLogger } from '@common/logger/logger.service.js';
import { InternalServerErrorException, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { Transporter } from 'nodemailer';
import { IMailProvider, MailRecipient } from '../types/mail.types.js';

export class MailpitProvider implements IMailProvider, OnModuleDestroy {
  private readonly transporter: Transporter;
  private readonly fromEmail: string;
  private readonly fromName: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly logger: AppLogger,
  ) {
    const host = this.configService.get<string>(
      'MAILPIT_SMTP_HOST',
      '127.0.0.1',
    );
    const port = Number(
      this.configService.get<number>('MAILPIT_SMTP_PORT', 1025),
    );
    const timeoutMs = Number(
      this.configService.get<number>('MAIL_TIMEOUT_MS', 8000),
    );

    this.fromEmail = this.configService.getOrThrow<string>('MAIL_FROM_ADDRESS');
    this.fromName = this.configService.get<string>(
      'MAIL_FROM_NAME',
      'No Reply',
    );
    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure: false,
      pool: true,
      maxConnections: 3,
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
    });
  }

  async sendEmail(
    to: MailRecipient,
    subject: string,
    htmlContent: string,
  ): Promise<void> {
    const sanitizedSubject = subject.replace(/[\r\n]+/g, ' ').trim();
    if (!sanitizedSubject) {
      throw new InternalServerErrorException('Email subject cannot be empty');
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

      this.logger.log(`Mailpit captured email for ${to.email}`);
    } catch (error) {
      this.logger.error(
        'Mailpit SMTP delivery failed',
        error instanceof Error
          ? (error.stack ?? error.message)
          : 'Unknown error',
      );
      throw new InternalServerErrorException(
        'Failed to send email to local Mailpit',
      );
    }
  }

  onModuleDestroy(): void {
    this.transporter.close();
  }
}
