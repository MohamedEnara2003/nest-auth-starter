import { AppLogger } from '@common/logger/logger.service.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import { MailService } from './mail.service.js';
import { MailJobName } from './types/mail.types.js';
import { hashMailRecipient } from './utils/mail-recipient-hash.util.js';

describe('MailService logging', () => {
  it('logs only recipient hashes after successful delivery', async () => {
    const logger = { mailEvent: vi.fn() };
    const service = new MailService(
      {
        prepareOtpPayload: vi.fn().mockResolvedValue({
          subject: 'Your code',
          htmlContent: '<p>123456</p>',
        }),
      } as never,
      { sendEmail: vi.fn().mockResolvedValue(undefined) } as never,
      logger as unknown as AppLogger,
    );

    await service.sendOtpEmail({
      email: 'User@example.test',
      OTP: '123456',
      type: 'confirm_email' as never,
    });

    expect(logger.mailEvent).toHaveBeenCalledWith('mail.sent', {
      jobName: MailJobName.SEND_OTP,
      recipientHash: hashMailRecipient('User@example.test'),
    });
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain('123456');
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain(
      'User@example.test',
    );
  });

  it('does not send a password-reset email for no-op jobs', async () => {
    const sendEmail = vi.fn().mockResolvedValue(undefined);
    const service = new MailService(
      { preparePasswordResetPayload: vi.fn() } as never,
      { sendEmail } as never,
      { mailEvent: vi.fn() } as never,
    );

    await service.sendPasswordResetEmail({ type: 'noop' });

    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('sends email-changed notices and logs only recipient hashes', async () => {
    const logger = { mailEvent: vi.fn() };
    const sendEmail = vi.fn().mockResolvedValue(undefined);
    const service = new MailService(
      {
        prepareEmailChangedNoticePayload: vi.fn().mockResolvedValue({
          subject: 'Email updated',
          htmlContent: '<p>Updated</p>',
        }),
      } as never,
      { sendEmail } as never,
      logger as unknown as AppLogger,
    );

    await service.sendEmailChangedNotice({
      email: 'New@example.test',
      variant: 'new',
    });

    expect(sendEmail).toHaveBeenCalledOnce();
    expect(logger.mailEvent).toHaveBeenCalledWith('mail.sent', {
      jobName: MailJobName.SEND_EMAIL_CHANGED_NOTICE,
      variant: 'new',
      recipientHash: hashMailRecipient('New@example.test'),
    });
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain(
      'New@example.test',
    );
  });

  it('sends two-factor notices and logs only recipient hashes and variant', async () => {
    const logger = { mailEvent: vi.fn() };
    const sendEmail = vi.fn().mockResolvedValue(undefined);
    const prepareTwoFactorNoticePayload = vi.fn().mockResolvedValue({
      subject: 'Recovery code used',
      htmlContent: '<p>2 remaining</p>',
    });
    const service = new MailService(
      { prepareTwoFactorNoticePayload } as never,
      { sendEmail } as never,
      logger as unknown as AppLogger,
    );

    await service.sendTwoFactorNotice({
      email: 'Totp@example.test',
      userName: 'Totp User',
      variant: 'recovery_used',
      remainingCodesCount: 2,
      lang: SupportedLanguage.AR,
    });

    expect(prepareTwoFactorNoticePayload).toHaveBeenCalledWith(
      'Totp User',
      'recovery_used',
      2,
      'ar',
    );
    expect(sendEmail).toHaveBeenCalledOnce();
    expect(logger.mailEvent).toHaveBeenCalledWith('mail.sent', {
      jobName: MailJobName.SEND_TWO_FACTOR_NOTICE,
      variant: 'recovery_used',
      recipientHash: hashMailRecipient('Totp@example.test'),
    });
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain(
      'Totp@example.test',
    );
  });

  it('sends OAuth security notices and logs only recipient hash, provider, and variant', async () => {
    const logger = { mailEvent: vi.fn() };
    const sendEmail = vi.fn().mockResolvedValue(undefined);
    const prepareOAuthNoticePayload = vi.fn().mockResolvedValue({
      subject: 'External account unlinked',
      htmlContent: '<p>Unlinked</p>',
    });
    const service = new MailService(
      { prepareOAuthNoticePayload } as never,
      { sendEmail } as never,
      logger as unknown as AppLogger,
    );

    await service.sendOAuthNotice({
      email: 'OAuth@example.test',
      userName: 'OAuth User',
      provider: 'Google',
      variant: 'unlinked',
      lang: SupportedLanguage.EN,
    });

    expect(prepareOAuthNoticePayload).toHaveBeenCalledWith(
      'OAuth User',
      'Google',
      'unlinked',
      'en',
    );
    expect(sendEmail).toHaveBeenCalledOnce();
    expect(logger.mailEvent).toHaveBeenCalledWith('mail.sent', {
      jobName: MailJobName.SEND_OAUTH_NOTICE,
      provider: 'Google',
      variant: 'unlinked',
      recipientHash: hashMailRecipient('OAuth@example.test'),
    });
    expect(JSON.stringify(logger.mailEvent.mock.calls)).not.toContain(
      'OAuth@example.test',
    );
  });
});
