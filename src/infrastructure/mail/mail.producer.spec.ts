import type { Queue } from 'bullmq';
import { AppLogger } from '@common/logger/logger.service.js';
import { MailProducer } from './mail.producer.js';
import { MailJobName } from './types/mail.types.js';
import { hashMailRecipient } from './utils/mail-recipient-hash.util.js';

describe('MailProducer logging', () => {
  it('emits an enqueue event without email or OTP data', async () => {
    const queue = { add: vi.fn().mockResolvedValue(undefined) };
    const logger = { mailEvent: vi.fn() };
    const producer = new MailProducer(
      queue as unknown as Queue,
      logger as unknown as AppLogger,
    );

    await producer.enqueueOtpEmail({
      email: 'User@example.test',
      OTP: '123456',
      type: 'confirm_email' as never,
    });

    expect(logger.mailEvent).toHaveBeenCalledWith('mail.enqueued', {
      jobName: MailJobName.SEND_OTP,
      recipientHash: hashMailRecipient('User@example.test'),
    });
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain('123456');
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain(
      'User@example.test',
    );
  });

  it('removes reset jobs on completion or final failure and logs no reset secrets', async () => {
    const queue = { add: vi.fn().mockResolvedValue(undefined) };
    const logger = { mailEvent: vi.fn() };
    const producer = new MailProducer(
      queue as unknown as Queue,
      logger as unknown as AppLogger,
    );
    const email = 'Reset-User@example.test';
    const token = 'reset-locator.reset-secret';

    await producer.enqueuePasswordResetEmail({
      type: 'send',
      email,
      resetUrl: `https://example.test/reset-password?token=${token}`,
    });

    expect(queue.add).toHaveBeenCalledWith(
      MailJobName.SEND_PASSWORD_RESET,
      expect.objectContaining({
        email,
        resetUrl: expect.stringContaining(token),
      }),
      expect.objectContaining({ removeOnComplete: true, removeOnFail: true }),
    );
    expect(logger.mailEvent).toHaveBeenCalledWith('mail.enqueued', {
      jobName: MailJobName.SEND_PASSWORD_RESET,
      recipientHash: hashMailRecipient(email),
    });
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain(email);
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain(token);

    await producer.enqueuePasswordResetEmail({ type: 'noop' });
    expect(queue.add).toHaveBeenLastCalledWith(
      MailJobName.SEND_PASSWORD_RESET,
      { type: 'noop' },
      expect.objectContaining({ removeOnComplete: true, removeOnFail: true }),
    );
  });

  it('enqueues email-changed notices with secret-safe retention and hashed logs', async () => {
    const queue = { add: vi.fn().mockResolvedValue(undefined) };
    const logger = { mailEvent: vi.fn() };
    const producer = new MailProducer(
      queue as unknown as Queue,
      logger as unknown as AppLogger,
    );

    await producer.enqueueEmailChangedNotice({
      email: 'Old@example.test',
      variant: 'old',
    });

    expect(queue.add).toHaveBeenCalledWith(
      MailJobName.SEND_EMAIL_CHANGED_NOTICE,
      expect.objectContaining({ email: 'Old@example.test', variant: 'old' }),
      expect.objectContaining({ removeOnComplete: true, removeOnFail: true }),
    );
    expect(logger.mailEvent).toHaveBeenCalledWith('mail.enqueued', {
      jobName: MailJobName.SEND_EMAIL_CHANGED_NOTICE,
      variant: 'old',
      recipientHash: hashMailRecipient('Old@example.test'),
    });
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain(
      'Old@example.test',
    );
  });

  it('enqueues two-factor notices with optional jobId deduplication and hashed logs', async () => {
    const queue = { add: vi.fn().mockResolvedValue(undefined) };
    const logger = { mailEvent: vi.fn() };
    const producer = new MailProducer(
      queue as unknown as Queue,
      logger as unknown as AppLogger,
    );

    await producer.enqueueTwoFactorNotice({
      email: 'User@example.test',
      variant: 'legacy_reset',
      jobId: 'legacy-reset:user-1',
    });

    expect(queue.add).toHaveBeenCalledWith(
      MailJobName.SEND_TWO_FACTOR_NOTICE,
      expect.objectContaining({
        email: 'User@example.test',
        variant: 'legacy_reset',
      }),
      expect.objectContaining({
        removeOnComplete: true,
        removeOnFail: true,
        jobId: 'legacy-reset:user-1',
      }),
    );

    await producer.enqueueTwoFactorNotice({
      email: 'User@example.test',
      variant: 'enabled',
    });
    const secondOpts = queue.add.mock.calls[1][2] as Record<string, unknown>;
    expect(secondOpts).toEqual({
      removeOnComplete: true,
      removeOnFail: true,
    });
    expect(secondOpts).not.toHaveProperty('jobId');
    expect(logger.mailEvent).toHaveBeenCalledWith('mail.enqueued', {
      jobName: MailJobName.SEND_TWO_FACTOR_NOTICE,
      variant: 'legacy_reset',
      recipientHash: hashMailRecipient('User@example.test'),
    });
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain(
      'User@example.test',
    );
  });

  it('enqueues OAuth security notices with secret-safe retention and hashed logs', async () => {
    const queue = { add: vi.fn().mockResolvedValue(undefined) };
    const logger = { mailEvent: vi.fn() };
    const producer = new MailProducer(
      queue as unknown as Queue,
      logger as unknown as AppLogger,
    );

    await producer.enqueueOAuthNotice({
      email: 'OAuth@example.test',
      provider: 'Google',
      variant: 'linked',
    });

    expect(queue.add).toHaveBeenCalledWith(
      MailJobName.SEND_OAUTH_NOTICE,
      expect.objectContaining({
        email: 'OAuth@example.test',
        provider: 'Google',
        variant: 'linked',
      }),
      expect.objectContaining({ removeOnComplete: true, removeOnFail: true }),
    );
    expect(logger.mailEvent).toHaveBeenCalledWith('mail.enqueued', {
      jobName: MailJobName.SEND_OAUTH_NOTICE,
      provider: 'Google',
      variant: 'linked',
      recipientHash: hashMailRecipient('OAuth@example.test'),
    });
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain(
      'OAuth@example.test',
    );
  });
});
