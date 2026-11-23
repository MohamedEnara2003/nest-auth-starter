import { AppLogger } from '@common/logger/logger.service.js';
import { ConfigService } from '@nestjs/config';
import type { Job } from 'bullmq';
import { MailProcessor } from './mail.processor.js';
import { MailService } from './mail.service.js';
import { MailJobName, type MailJobMap } from './types/mail.types.js';

describe('MailProcessor job expiration', () => {
  const logger = {
    error: vi.fn(),
    log: vi.fn(),
    mailEvent: vi.fn(),
  };
  const mailService = {
    sendOtpEmail: vi.fn().mockResolvedValue(undefined),
    sendAccountExistsEmail: vi.fn().mockResolvedValue(undefined),
    sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
    sendEmailChangedNotice: vi.fn().mockResolvedValue(undefined),
    sendTwoFactorNotice: vi.fn().mockResolvedValue(undefined),
    sendOAuthNotice: vi.fn().mockResolvedValue(undefined),
  };
  let processor: MailProcessor;

  beforeEach(() => {
    vi.clearAllMocks();
    processor = new MailProcessor(
      {
        getOrThrow: vi.fn((key: string) =>
          key === 'OTP_EXPIRATION_TIME'
            ? 300
            : key === 'PASSWORD_RESET_TTL_SECONDS'
              ? 3_600
              : false,
        ),
      } as unknown as ConfigService,
      logger as unknown as AppLogger,
      mailService as unknown as MailService,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('expires OTP jobs at the configured OTP lifetime', async () => {
    const now = 1_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const job = {
      id: 'otp-job',
      name: MailJobName.SEND_OTP,
      timestamp: now - 301_000,
      data: { email: 'user@example.test', OTP: '123456' },
    } as Job<MailJobMap[MailJobName]>;

    await expect(processor.process(job)).rejects.toMatchObject({
      name: 'UnrecoverableError',
    });
    expect(mailService.sendOtpEmail).not.toHaveBeenCalled();
  });

  it('keeps the general mail lifetime for non-OTP jobs', async () => {
    const now = 1_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const job = {
      id: 'account-exists-job',
      name: MailJobName.SEND_ACCOUNT_EXISTS,
      timestamp: now - 301_000,
      data: { email: 'user@example.test' },
    } as Job<MailJobMap[MailJobName]>;

    await expect(processor.process(job)).resolves.toBeUndefined();
    expect(mailService.sendAccountExistsEmail).toHaveBeenCalledOnce();
  });

  it('expires reset mail at the reset TTL and skips no-op jobs without sending', async () => {
    const now = 1_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const expiredJob = {
      id: 'expired-reset-job',
      name: 'send-password-reset',
      timestamp: now - 3_601_000,
      data: { type: 'send', email: 'user@example.test' },
    } as Job<MailJobMap[MailJobName]>;

    await expect(processor.process(expiredJob)).rejects.toMatchObject({
      name: 'UnrecoverableError',
    });

    const noOpJob = {
      id: 'unknown-reset-job',
      name: 'send-password-reset',
      timestamp: now,
      data: { type: 'noop' },
    } as Job<MailJobMap[MailJobName]>;
    await expect(processor.process(noOpJob)).resolves.toBeUndefined();
    expect(mailService.sendPasswordResetEmail).toHaveBeenCalledWith({
      type: 'noop',
    });
  });

  it('emits sanitized permanent-failure mail events', () => {
    const failedHandlers: Array<(job: Job, error: Error) => void> = [];
    const worker = {
      name: 'mail',
      on: vi.fn((event: string, handler: (job: Job, error: Error) => void) => {
        if (event === 'failed') failedHandlers.push(handler);
      }),
      run: vi.fn().mockResolvedValue(undefined),
    };
    Object.defineProperty(processor, 'worker', { value: worker });
    processor.onApplicationBootstrap();
    const job = {
      id: 'otp-job',
      name: MailJobName.SEND_OTP,
      data: { email: 'user@example.test', OTP: '123456' },
      opts: { attempts: 1 },
      attemptsMade: 1,
      queueName: 'mail',
    } as Job<MailJobMap[MailJobName]>;

    failedHandlers[0](job, new Error('provider response included 123456'));

    expect(logger.mailEvent).toHaveBeenCalledWith(
      'mail.permanent_failure',
      expect.objectContaining({
        jobId: 'otp-job',
        jobName: MailJobName.SEND_OTP,
        recipientHash: expect.any(String),
        reason: 'Error',
      }),
    );
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain('123456');
  });

  it('does not log reset email, link, or provider error details on permanent failure', () => {
    const failedHandlers: Array<(job: Job, error: Error) => void> = [];
    const worker = {
      name: 'mail',
      on: vi.fn((event: string, handler: (job: Job, error: Error) => void) => {
        if (event === 'failed') failedHandlers.push(handler);
      }),
      run: vi.fn().mockResolvedValue(undefined),
    };
    Object.defineProperty(processor, 'worker', { value: worker });
    processor.onApplicationBootstrap();
    const email = 'reset-user@example.test';
    const token = 'reset-locator.reset-secret';
    const job = {
      id: 'reset-job',
      name: 'send-password-reset',
      data: {
        type: 'send',
        email,
        resetUrl: `https://example.test/reset-password?token=${token}`,
      },
      opts: { attempts: 1 },
      attemptsMade: 1,
      queueName: 'mail',
    } as Job<MailJobMap[MailJobName]>;

    failedHandlers[0](
      job,
      new Error(`provider rejected ${token} for ${email}`),
    );

    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(email);
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(token);
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain(email);
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain(token);
  });

  it('dispatches two-factor notice jobs to MailService', async () => {
    const now = 1_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const job = {
      id: 'legacy-reset:user-1',
      name: MailJobName.SEND_TWO_FACTOR_NOTICE,
      timestamp: now,
      data: {
        email: 'user@example.test',
        variant: 'legacy_reset',
        lang: 'en',
      },
    } as Job<MailJobMap[MailJobName]>;

    await expect(processor.process(job)).resolves.toBeUndefined();
    expect(mailService.sendTwoFactorNotice).toHaveBeenCalledWith(job.data);
  });

  it('dispatches OAuth security notice jobs to MailService', async () => {
    const now = 1_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const job = {
      id: 'oauth-notice-1',
      name: MailJobName.SEND_OAUTH_NOTICE,
      timestamp: now,
      data: {
        email: 'user@example.test',
        provider: 'Google',
        variant: 'linked',
        lang: 'en',
      },
    } as Job<MailJobMap[MailJobName]>;

    await expect(processor.process(job)).resolves.toBeUndefined();
    expect(mailService.sendOAuthNotice).toHaveBeenCalledWith(job.data);
  });
});
