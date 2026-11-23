import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getEnv } from '@config/configuration.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { ConsoleMailProvider } from './providers/console-mail.provider.js';
import { MailpitProvider } from './providers/mailpit.provider.js';
import { SmtpMailProvider } from './providers/smtp-mail.provider.js';
import { MailTemplatesService } from './templates/mail-templates.service.js';
import { MailService } from './mail.service.js';
import { EmailProvider, MAIL_PROVIDER } from './types/mail.types.js';
import type { IMailProvider } from './types/mail.types.js';
import { MailProducer } from './mail.producer.js';
import { MailProcessor } from './mail.processor.js';

@Module({
  providers: [
    MailService,
    MailTemplatesService,
    MailProducer,
    MailProcessor,
    {
      provide: MAIL_PROVIDER,
      inject: [ConfigService, AppLogger],
      useFactory: (
        configService: ConfigService,
        logger: AppLogger,
      ): IMailProvider => {
        switch (getEnv(configService, 'MAIL_PROVIDER')) {
          case EmailProvider.CONSOLE:
            return new ConsoleMailProvider(logger, configService);
          case EmailProvider.MAILPIT:
            return new MailpitProvider(configService, logger);
          case EmailProvider.SMTP:
            return new SmtpMailProvider(configService, logger);
          default:
            throw new Error('Unsupported email provider');
        }
      },
    },
  ],
  exports: [MailProducer],
})
export class MailModule {}
