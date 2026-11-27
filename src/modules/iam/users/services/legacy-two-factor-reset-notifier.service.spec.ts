import { AppLogger } from '@common/logger/logger.service.js';
import { MailProducer } from '@infrastructure/mail/mail.producer.js';
import type { DataSource } from 'typeorm';
import { UserStatus } from '../enums/user-status.enum.js';
import { LegacyTwoFactorResetNotifier } from './legacy-two-factor-reset-notifier.service.js';

describe('LegacyTwoFactorResetNotifier', () => {
  it('enqueues legacy_reset notices with deterministic jobId for active users and marks inactive users notified without sending', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM "two_factor_legacy_reset_notices"')) {
        return [
          {
            userId: 'user-en',
            email: 'en@example.test',
            displayName: 'English User',
            locale: 'en',
            status: UserStatus.ACTIVE,
          },
          {
            userId: 'user-ar',
            email: 'ar@example.test',
            displayName: null,
            locale: 'ar',
            status: UserStatus.ACTIVE,
          },
          {
            userId: 'user-del',
            email: 'del@example.test',
            displayName: 'Deleted User',
            locale: 'en',
            status: UserStatus.DELETED,
          },
        ];
      }
      return undefined;
    });

    const dataSource = {
      query: vi.fn().mockResolvedValue([{ exists: true }]),
      transaction: vi.fn(
        async (fn: (em: { query: typeof query }) => Promise<number>) =>
          fn({ query }),
      ),
    } as unknown as DataSource;

    const mailProducer = {
      enqueueTwoFactorNotice: vi.fn().mockResolvedValue(undefined),
    } as unknown as MailProducer;

    const logger = {
      error: vi.fn(),
      securityEvent: vi.fn(),
    } as unknown as AppLogger;

    const notifier = new LegacyTwoFactorResetNotifier(
      dataSource,
      mailProducer,
      logger,
    );

    await expect(notifier.drainNotices(10)).resolves.toBe(3);

    expect(mailProducer.enqueueTwoFactorNotice).toHaveBeenCalledTimes(2);
    expect(mailProducer.enqueueTwoFactorNotice).toHaveBeenNthCalledWith(1, {
      email: 'en@example.test',
      userName: 'English User',
      variant: 'legacy_reset',
      lang: 'en',
      jobId: 'legacy-reset:user-en',
    });
    expect(mailProducer.enqueueTwoFactorNotice).toHaveBeenNthCalledWith(2, {
      email: 'ar@example.test',
      userName: undefined,
      variant: 'legacy_reset',
      lang: 'ar',
      jobId: 'legacy-reset:user-ar',
    });
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('SET "notified_at" = now()'),
      [['user-en', 'user-ar', 'user-del']],
    );
  });

  it('returns 0 cleanly when the transient notice table does not exist', async () => {
    const dataSource = {
      query: vi.fn().mockResolvedValue([{ exists: false }]),
      transaction: vi.fn(),
    } as unknown as DataSource;

    const notifier = new LegacyTwoFactorResetNotifier(
      dataSource,
      {} as MailProducer,
      { error: vi.fn(), securityEvent: vi.fn() } as unknown as AppLogger,
    );

    await expect(notifier.drainNotices()).resolves.toBe(0);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });
});
