import { Global, Module } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AppLogger } from '@common/logger/logger.service.js';
import { QUEUE_NAMES } from '../queue/queue.constants.js';
import { ConsoleMailProvider } from './providers/console-mail.provider.js';
import { MailpitProvider } from './providers/mailpit.provider.js';
import { SmtpMailProvider } from './providers/smtp-mail.provider.js';
import { MailModule } from './mail.module.js';
import { MailTemplatesService } from './templates/mail-templates.service.js';
import { MAIL_PROVIDER } from './types/mail.types.js';

describe('MailModule', () => {
  async function resolveProvider(
    providerName: 'console' | 'mailpit' | 'smtp',
    nodeEnv = 'development',
  ) {
    const configService = new ConfigService({
      NODE_ENV: nodeEnv,
      MAIL_PROVIDER: providerName,
      MAIL_FROM_ADDRESS: 'no-reply@example.test',
      SMTP_HOST: 'smtp.example.test',
      SMTP_PORT: 465,
      SMTP_USER: 'mailer',
      SMTP_PASSWORD: 'smtp-secret',
      SMTP_SECURE: true,
      MAIL_TIMEOUT_MS: 8000,
    });
    const logger = new AppLogger();
    const logSpy = vi.spyOn(logger, 'log').mockImplementation(() => undefined);

    @Global()
    @Module({
      providers: [
        { provide: ConfigService, useValue: configService },
        { provide: AppLogger, useValue: logger },
      ],
      exports: [ConfigService, AppLogger],
    })
    class TestConfigModule {}

    @Global()
    @Module({
      providers: [
        {
          provide: getQueueToken(QUEUE_NAMES.MAIL),
          useValue: { add: vi.fn() },
        },
      ],
      exports: [getQueueToken(QUEUE_NAMES.MAIL)],
    })
    class TestQueueModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [TestConfigModule, TestQueueModule, MailModule],
    })
      .overrideProvider(MailTemplatesService)
      .useValue({})
      .compile();

    return { moduleRef, logSpy };
  }

  it('uses the console provider without external SMTP configuration', async () => {
    const { moduleRef, logSpy } = await resolveProvider('console');
    const provider = moduleRef.get<ConsoleMailProvider>(MAIL_PROVIDER);

    expect(provider).toBeInstanceOf(ConsoleMailProvider);
    await provider.sendEmail(
      { email: 'user@example.test', userName: 'Test User' },
      'Test email',
      '<p>One-time code: 123456</p>',
    );
    expect(logSpy).toHaveBeenCalledWith(
      '[Development email captured]',
      expect.objectContaining({ subject: 'Test email' }),
    );
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('123456');
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain(
      'user@example.test',
    );
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('Test User');
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('<p>');

    await moduleRef.close();
  });

  it('refuses to construct the console provider in production', async () => {
    await expect(resolveProvider('console', 'production')).rejects.toThrow(
      'ConsoleMailProvider cannot be used in production',
    );
  });

  it('supports Mailpit as an optional local SMTP provider', async () => {
    const { moduleRef } = await resolveProvider('mailpit');

    expect(moduleRef.get(MAIL_PROVIDER)).toBeInstanceOf(MailpitProvider);
    await moduleRef.close();
  });

  it('resolves the authenticated SMTP provider', async () => {
    const { moduleRef } = await resolveProvider('smtp');

    expect(moduleRef.get(MAIL_PROVIDER)).toBeInstanceOf(SmtpMailProvider);
    await moduleRef.close();
  });
});
